// Build with the Windows SDK (userenv.lib, advapi32.lib) or MinGW-w64.
// Launch only inside the approved project's AppContainer. No fallback token.
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <aclapi.h>
#include <userenv.h>
#include <sddl.h>
#include <string>
#include <vector>
#include <cstdio>
#include <cwctype>
#include <algorithm>

// Refuse a tree containing a junction, symlink, mount point, or an unreadable
// directory before allowing inheritable access on the selected project.
static bool regularTree(const std::wstring& root) {
  std::vector<std::wstring> pending{root};
  size_t visited = 0;
  while (!pending.empty()) {
    std::wstring directory = std::move(pending.back());
    pending.pop_back();
    WIN32_FIND_DATAW item{};
    HANDLE search = FindFirstFileW((directory + L"\\*").c_str(), &item);
    if (search == INVALID_HANDLE_VALUE) return false;
    bool ok = true;
    do {
      const std::wstring name(item.cFileName);
      if (name == L"." || name == L"..") continue;
      if (++visited > 1000000 || item.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) { ok=false; break; }
      const std::wstring path = directory + L"\\" + name;
      if (item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) { pending.push_back(path); continue; }
      HANDLE file = CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
      if (file == INVALID_HANDLE_VALUE) { ok = false; break; }
      BY_HANDLE_FILE_INFORMATION info{};
      ok = GetFileInformationByHandle(file, &info) && info.nNumberOfLinks == 1 &&
           !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT);
      CloseHandle(file);
      if (!ok) break;
    } while (FindNextFileW(search,&item));
    const DWORD error=GetLastError();
    FindClose(search);
    if (!ok || error != ERROR_NO_MORE_FILES) return false;
  }
  return true;
}

static bool allowPath(wchar_t* path, PSID sid, bool directory) {
  const DWORD attrs = GetFileAttributesW(path);
  if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_REPARSE_POINT) ||
      bool(attrs & FILE_ATTRIBUTE_DIRECTORY) != directory) return false;
  PACL previous = nullptr, next = nullptr;
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr,
                            &previous, nullptr, &descriptor) != ERROR_SUCCESS) return false;
  EXPLICIT_ACCESSW entry{};
  entry.grfAccessPermissions = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE |
                               (directory ? FILE_GENERIC_WRITE | FILE_DELETE_CHILD : 0);
  entry.grfAccessMode = GRANT_ACCESS;
  entry.grfInheritance = directory ? SUB_CONTAINERS_AND_OBJECTS_INHERIT : NO_INHERITANCE;
  entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  entry.Trustee.ptstrName = reinterpret_cast<wchar_t*>(sid);
  bool ok = SetEntriesInAclW(1,&entry,previous,&next) == ERROR_SUCCESS &&
            SetNamedSecurityInfoW(path,SE_FILE_OBJECT,DACL_SECURITY_INFORMATION,nullptr,nullptr,next,nullptr) == ERROR_SUCCESS;
  LocalFree(next); LocalFree(descriptor);
  if (!ok || !directory) return ok;
  PSECURITY_DESCRIPTOR label = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"S:(ML;OICI;NW;;;LW)", SDDL_REVISION_1, &label, nullptr)) return false;
  PACL sacl = nullptr;
  BOOL present = FALSE, defaulted = FALSE;
  ok = GetSecurityDescriptorSacl(label, &present, &sacl, &defaulted) && present &&
       SetNamedSecurityInfoW(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, nullptr, nullptr, nullptr, sacl) == ERROR_SUCCESS;
  LocalFree(label);
  return ok;
}

static std::wstring quote(const std::wstring& text) {
  std::wstring result = L"\"";
  size_t slashes = 0;
  for (auto c : text) {
    if (c == L'\\') { ++slashes; continue; }
    result.append(c == L'"' ? slashes * 2 + 1 : slashes,L'\\');
    result += c;
    slashes = 0;
  }
  result.append(slashes * 2,L'\\');
  return result + L"\"";
}

int wmain(int argc,wchar_t** argv) {
  // profile, project, private runtime directory, executable, arguments...
  if (argc < 5) return 64;
  std::wstring profile(argv[1]);
  if (profile.size() != 32 || profile.substr(0, 8) != L"AgenC.OA" ||
      !std::all_of(profile.begin()+8,profile.end(),[](wchar_t c){ return iswxdigit(c) != 0; })) return 64;
  PSID sid = nullptr;
  HRESULT hr = CreateAppContainerProfile(argv[1],argv[1],L"AgenC project chat",nullptr,0,&sid);
  if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) hr = DeriveAppContainerSidFromAppContainerName(argv[1],&sid);
  if (FAILED(hr)) return 77;
  if (!regularTree(argv[2]) || !regularTree(argv[3])) return 77;
  if (!allowPath(argv[2],sid,true) || !allowPath(argv[3],sid,true) || !allowPath(argv[4],sid,false)) return 77;
  BYTE network[SECURITY_MAX_SID_SIZE]; DWORD bytes = sizeof(network);
  if (!CreateWellKnownSid(WinCapabilityInternetClientSid,nullptr,network,&bytes)) return 77;
  SID_AND_ATTRIBUTES capability{network,SE_GROUP_ENABLED};
  SECURITY_CAPABILITIES caps{sid,&capability,1,0};
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr,2,0,&size);
  std::vector<BYTE> mem(size);
  auto list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(mem.data());
  if (!InitializeProcThreadAttributeList(list,2,0,&size) ||
      !UpdateProcThreadAttribute(list,0,PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,&caps,sizeof(caps),nullptr,nullptr)) return 77;
  HANDLE streams[3];
  DWORD indices[] = { STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE };
  for (int i=0;i<3;i++) {
    if (!DuplicateHandle(GetCurrentProcess(),GetStdHandle(indices[i]),GetCurrentProcess(),&streams[i],0,TRUE,DUPLICATE_SAME_ACCESS)) return 77;
  }
  if (!UpdateProcThreadAttribute(list,0,PROC_THREAD_ATTRIBUTE_HANDLE_LIST,streams,sizeof(streams),nullptr,nullptr)) return 77;
  STARTUPINFOEXW si{}; si.StartupInfo.cb=sizeof(si); si.lpAttributeList=list;
  si.StartupInfo.dwFlags=STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput=streams[0]; si.StartupInfo.hStdOutput=streams[1]; si.StartupInfo.hStdError=streams[2];
  std::wstring command = quote(argv[4]);
  for (int i=5;i<argc;i++) command += L" " + quote(argv[i]);
  HANDLE group = CreateJobObjectW(nullptr,nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!group || !SetInformationJobObject(group,JobObjectExtendedLimitInformation,&limits,sizeof(limits))) return 77;
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(argv[4],&command[0],nullptr,nullptr,TRUE,EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
                      nullptr,argv[2],&si.StartupInfo,&child)) return 77;
  HANDLE token{}; DWORD container=0, actual=0;
  bool isolated = OpenProcessToken(child.hProcess,TOKEN_QUERY,&token) &&
      GetTokenInformation(token,TokenIsAppContainer,&container,sizeof(container),&actual) && container &&
      AssignProcessToJobObject(group,child.hProcess);
  if (!isolated || ResumeThread(child.hThread) == DWORD(-1)) { TerminateProcess(child.hProcess,77); return 77; }
  WaitForSingleObject(child.hProcess,INFINITE);
  DWORD result=1; GetExitCodeProcess(child.hProcess,&result);
  CloseHandle(group); CloseHandle(token); CloseHandle(child.hThread); CloseHandle(child.hProcess);
  DeleteProcThreadAttributeList(list); FreeSid(sid);
  return (int)result;
}
