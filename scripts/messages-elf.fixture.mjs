// A load segment, dynamic table and one version requirement. The unrelated
// GLIBC_9.9 string must not affect the measured floor.
export function elf(version = "2.38", library = "libc.so.6") {
  const b = Buffer.alloc(512);
  const put = (at, value) => b.writeUInt32LE(value, at);
  b.write("7f454c46020101", "hex");
  b.writeUInt16LE(3, 16);
  b.writeUInt16LE(62, 18);
  put(24, 4096);
  put(32, 64);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(2, 56);
  put(64, 1);
  put(96, b.length);
  put(120, 2);
  put(128, 176);
  put(152, 96);
  for (const [i, [tag, value]] of [[1, 0], [5, 288], [10, 96], [0x6ffffffe, 384], [0x6fffffff, 1]].entries()) {
    put(176 + 16 * i, tag);
    put(184 + 16 * i, value);
  }
  b.write(library, 288);
  b.write("GLIBC_" + version, 320);
  b.write("GLIBC_9.9", 352);
  b.writeUInt16LE(1, 384);
  b.writeUInt16LE(1, 386);
  put(392, 16);
  put(408, 32);
  return b;
}
