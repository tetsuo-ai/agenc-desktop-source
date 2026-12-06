// Build with MinGW-w64, as packaging/windows-market/market-appcontainer.exe is
// built, or with the Windows SDK (userenv.lib, advapi32.lib).
//
// The Market listener for one AppContainer chat. Node cannot put an ACE for an
// AppContainer SID on a named pipe, so this fixed helper owns the listener and
// carries bytes over its stdio. Node never opens a second, less restricted
// listener behind it.
//
//   market-pipe.exe <\\.\pipe\LOCAL\agenc-...> <AgenC.OA + 24 hex>
//
// stdout lines: "ready" once the first instance exists, "<id> +" when a client
// connects, "<id> <base64>" for its bytes, "<id> -" when it is gone.
// stdin lines:  "<id> <base64>" bytes for a client, "<id> -" to close it.
// End of stdin ends the helper.
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cwctype>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

static const char* alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static std::string encode(const BYTE* data, size_t size) {
  std::string out;
  out.reserve((size + 2) / 3 * 4);
  for (size_t i = 0; i < size; i += 3) {
    unsigned v = data[i] << 16 | (i + 1 < size ? data[i + 1] << 8 : 0) | (i + 2 < size ? data[i + 2] : 0);
    out += alphabet[v >> 18 & 63];
    out += alphabet[v >> 12 & 63];
    out += i + 1 < size ? alphabet[v >> 6 & 63] : '=';
    out += i + 2 < size ? alphabet[v & 63] : '=';
  }
  return out;
}

static bool decode(const std::string& text, size_t from, std::vector<BYTE>& out) {
  int value[256];
  std::fill(value, value + 256, -1);
  for (int i = 0; i < 64; i++) value[(unsigned char)alphabet[i]] = i;
  unsigned bits = 0;
  int count = 0;
  for (size_t i = from; i < text.size(); i++) {
    unsigned char c = (unsigned char)text[i];
    if (c == '=') break;
    if (c == '\r') continue;
    if (value[c] < 0) return false;
    bits = bits << 6 | value[c];
    count += 6;
    if (count >= 8) {
      count -= 8;
      out.push_back((BYTE)(bits >> count & 0xff));
    }
  }
  return true;
}

static std::mutex outputLock;
static void emit(const std::string& line) {
  std::lock_guard<std::mutex> guard(outputLock);
  std::string text = line + "\n";
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  const char* p = text.data();
  DWORD left = (DWORD)text.size(), written = 0;
  while (left > 0) {
    if (!WriteFile(out, p, left, &written, nullptr)) ExitProcess(0);
    p += written;
    left -= written;
  }
}

struct Client {
  HANDLE pipe = INVALID_HANDLE_VALUE;
  std::mutex writing;
  ~Client() {
    if (pipe != INVALID_HANDLE_VALUE) CloseHandle(pipe);
  }
};

static std::mutex clientsLock;
static std::map<int, std::shared_ptr<Client>> clients;

static std::shared_ptr<Client> find(int id) {
  std::lock_guard<std::mutex> guard(clientsLock);
  auto it = clients.find(id);
  return it == clients.end() ? nullptr : it->second;
}

static size_t clientCount() {
  std::lock_guard<std::mutex> guard(clientsLock);
  return clients.size();
}

// Wakes the client's reader, which then says "<id> -" and lets go.
static void closeClient(int id) {
  std::shared_ptr<Client> client;
  {
    std::lock_guard<std::mutex> guard(clientsLock);
    auto it = clients.find(id);
    if (it == clients.end()) return;
    client = it->second;
    clients.erase(it);
  }
  CancelIoEx(client->pipe, nullptr);
}

// One overlapped operation on a pipe opened with FILE_FLAG_OVERLAPPED, waited on.
static bool overlapped(HANDLE pipe, bool reading, void* data, DWORD size, DWORD* done) {
  OVERLAPPED op{};
  op.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!op.hEvent) return false;
  BOOL ok = reading ? ReadFile(pipe, data, size, nullptr, &op) : WriteFile(pipe, data, size, nullptr, &op);
  if (!ok && GetLastError() != ERROR_IO_PENDING) {
    CloseHandle(op.hEvent);
    return false;
  }
  ok = GetOverlappedResult(pipe, &op, done, TRUE);
  CloseHandle(op.hEvent);
  return ok != FALSE;
}

static void writeClient(int id, const std::vector<BYTE>& bytes) {
  std::shared_ptr<Client> client = find(id);
  if (!client) return;
  std::lock_guard<std::mutex> guard(client->writing);
  size_t sent = 0;
  while (sent < bytes.size()) {
    DWORD done = 0;
    if (!overlapped(client->pipe, false, (void*)(bytes.data() + sent), (DWORD)(bytes.size() - sent), &done) || done == 0) {
      closeClient(id);
      return;
    }
    sent += done;
  }
}

static void input() {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  std::string pending;
  char buffer[65536];
  DWORD count = 0;
  while (ReadFile(in, buffer, sizeof(buffer), &count, nullptr) && count > 0) {
    pending.append(buffer, count);
    size_t start = 0, newline;
    while ((newline = pending.find('\n', start)) != std::string::npos) {
      std::string line = pending.substr(start, newline - start);
      start = newline + 1;
      size_t space = line.find(' ');
      if (space == std::string::npos || space == 0 || space > 9) continue;
      int id = 0;
      bool digits = true;
      for (size_t i = 0; i < space; i++) {
        if (line[i] < '0' || line[i] > '9') { digits = false; break; }
        id = id * 10 + (line[i] - '0');
      }
      if (!digits) continue;
      if (line.compare(space + 1, std::string::npos, "-") == 0) { closeClient(id); continue; }
      std::vector<BYTE> bytes;
      if (decode(line, space + 1, bytes) && !bytes.empty()) writeClient(id, bytes);
    }
    pending.erase(0, start);
  }
  ExitProcess(0);
}

static bool sameUser(HANDLE pipe, PSID own) {
  if (!ImpersonateNamedPipeClient(pipe)) return false;
  bool same = false;
  HANDLE token = nullptr;
  if (OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &token)) {
    BYTE info[SECURITY_MAX_SID_SIZE + sizeof(TOKEN_USER)];
    DWORD size = 0;
    if (GetTokenInformation(token, TokenUser, info, sizeof(info), &size))
      same = EqualSid(reinterpret_cast<TOKEN_USER*>(info)->User.Sid, own) != FALSE;
    CloseHandle(token);
  }
  if (!RevertToSelf()) ExitProcess(70);
  return same;
}

static void serve(int id, std::shared_ptr<Client> client, PSID own) {
  std::vector<BYTE> buffer(16384);
  bool checked = false;
  for (;;) {
    DWORD count = 0;
    if (!overlapped(client->pipe, true, buffer.data(), (DWORD)buffer.size(), &count) || count == 0) break;
    // Only this user's processes (its AppContainer chat included) are served.
    if (!checked) {
      if (!sameUser(client->pipe, own)) break;
      checked = true;
    }
    emit(std::to_string(id) + " " + encode(buffer.data(), count));
  }
  closeClient(id);
  emit(std::to_string(id) + " -");
}

static bool userSid(std::vector<BYTE>& storage, std::wstring& text) {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
  DWORD size = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &size);
  storage.resize(size);
  bool ok = size > 0 && GetTokenInformation(token, TokenUser, storage.data(), size, &size);
  CloseHandle(token);
  if (!ok) return false;
  wchar_t* sid = nullptr;
  if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(storage.data())->User.Sid, &sid)) return false;
  text = sid;
  LocalFree(sid);
  return true;
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 3) return 64;
  const std::wstring name(argv[1]), profile(argv[2]);
  const std::wstring prefix = L"\\\\.\\pipe\\LOCAL\\agenc-";
  if (name.size() > prefix.size() + 90 || name.compare(0, prefix.size(), prefix) != 0 ||
      !std::all_of(name.begin() + prefix.size(), name.end(), [](wchar_t c) { return iswalnum(c) || c == L'-'; }) ||
      name.size() == prefix.size())
    return 64;
  if (profile.size() != 32 || profile.compare(0, 8, L"AgenC.OA") != 0 ||
      !std::all_of(profile.begin() + 8, profile.end(), [](wchar_t c) { return (c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'); }))
    return 64;

  std::vector<BYTE> own;
  std::wstring user;
  if (!userSid(own, user)) { fputs("market-pipe: no user SID\n", stderr); return 77; }
  PSID container = nullptr;
  if (FAILED(DeriveAppContainerSidFromAppContainerName(profile.c_str(), &container))) {
    fputs("market-pipe: no AppContainer SID\n", stderr);
    return 77;
  }
  wchar_t* containerText = nullptr;
  if (!ConvertSidToStringSidW(container, &containerText)) { FreeSid(container); return 77; }
  const std::wstring acl = L"D:P(A;;GA;;;" + user + L")(A;;GRGW;;;" + containerText + L")S:(ML;;NW;;;LW)";
  LocalFree(containerText);
  FreeSid(container);
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.c_str(), SDDL_REVISION_1, &descriptor, nullptr)) {
    fputs("market-pipe: pipe ACL\n", stderr);
    return 77;
  }
  SECURITY_ATTRIBUTES sa{sizeof(sa), descriptor, FALSE};
  PSID ownSid = reinterpret_cast<TOKEN_USER*>(own.data())->User.Sid;

  std::thread(input).detach();
  int next = 0;
  for (;;) {
    DWORD open = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (next == 0 ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0);
    HANDLE pipe = CreateNamedPipeW(name.c_str(), open, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                                   64, 65536, 65536, 0, &sa);
    if (pipe == INVALID_HANDLE_VALUE) {
      fprintf(stderr, "market-pipe: CreateNamedPipe failed: %lu\n", GetLastError());
      return 77;
    }
    if (next == 0) emit("ready");
    OVERLAPPED op{};
    op.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    BOOL connected = ConnectNamedPipe(pipe, &op);
    DWORD error = connected ? ERROR_SUCCESS : GetLastError();
    if (error == ERROR_IO_PENDING) {
      DWORD ignored = 0;
      connected = GetOverlappedResult(pipe, &op, &ignored, TRUE);
      error = connected ? ERROR_SUCCESS : GetLastError();
    }
    CloseHandle(op.hEvent);
    if (error != ERROR_SUCCESS && error != ERROR_PIPE_CONNECTED) {
      CloseHandle(pipe);
      continue;
    }
    const int id = ++next;
    auto client = std::make_shared<Client>();
    client->pipe = pipe;
    {
      std::lock_guard<std::mutex> guard(clientsLock);
      clients[id] = client;
    }
    emit(std::to_string(id) + " +");
    std::thread(serve, id, client, ownSid).detach();
    while (clientCount() >= 63) Sleep(10);
  }
}
