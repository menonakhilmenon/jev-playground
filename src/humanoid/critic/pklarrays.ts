// Minimal, non-executing reader for numpy arrays inside a Python pickle (protocol 2-5), for the AIST++ keypoint files
// (docs/critic.md). Downloads are untrusted data: this never imports, constructs or calls anything. It walks the opcode
// stream, keeps the strings and small integers it sees, and returns raw float64/float32 blobs whose byte length
// matches the most recent shape tuple, labelled with the most recent dict key. Unknown opcodes abort the file.

export interface PklArray { key: string; shape: number[]; dtype: 'f8' | 'f4'; data: Float64Array }

export function readPickleArrays(buf: Buffer): PklArray[] {
  const out: PklArray[] = [];
  const strings: string[] = [];
  let ints: number[] = [];
  let dtype: 'f8' | 'f4' = 'f8';
  let key = '';
  let i = 0;
  const u8 = () => buf[i++];
  const u16 = () => { const v = buf.readUInt16LE(i); i += 2; return v; };
  const u32 = () => { const v = buf.readUInt32LE(i); i += 4; return v; };
  const i32 = () => { const v = buf.readInt32LE(i); i += 4; return v; };
  const u64 = () => { const v = Number(buf.readBigUInt64LE(i)); i += 8; return v; };
  const str = (n: number) => { const s = buf.toString('utf8', i, i + n); i += n; return s; };
  const blob = (n: number) => {
    const b = buf.subarray(i, i + n);
    i += n;
    const itemsize = dtype === 'f8' ? 8 : 4;
    // the shape: the latest run of 3 (else 2) positive ints whose product matches the blob
    let shape: number[] = [];
    for (const len of [3, 2]) {
      for (let k = ints.length - len; k >= 0 && !shape.length; k--) {
        const s = ints.slice(k, k + len);
        if (s.every((x) => x > 0) && s.reduce((a, x) => a * x, 1) * itemsize === n) shape = s;
      }
      if (shape.length) break;
    }
    const count = shape.reduce((a, x) => a * x, 1);
    if (shape.length >= 2 && count * itemsize === n) {
      const data = new Float64Array(count);
      for (let k = 0; k < count; k++) data[k] = itemsize === 8 ? b.readDoubleLE(k * 8) : b.readFloatLE(k * 4);
      out.push({ key, shape, dtype, data });
    }
  };
  const pushStr = (s: string) => {
    strings.push(s);
    if (s === 'f8' || s === 'f4') dtype = s;
    else if (/^[a-z_][a-z0-9_]*$/i.test(s) && !/^(numpy|ndarray|dtype|_reconstruct)$/.test(s) && !s.includes('.')) { key = s; ints = []; }
  };
  while (i < buf.length) {
    const op = String.fromCharCode(u8());
    switch (op) {
      case '\x80': u8(); break; // PROTO
      case '\x95': u64(); break; // FRAME
      case '}': case ']': case ')': case '(': case 'N': case '\x88': case '\x89': case '\x94': case 'R': case 'b': case 't':
      case '\x85': case '\x86': case '\x87': case 's': case 'u': case 'a': case 'e': case '\x93': case '0': case '1': case '2':
        break;
      case '.': return out; // STOP
      case 'K': ints.push(u8()); break; // BININT1
      case 'M': ints.push(u16()); break; // BININT2
      case 'J': ints.push(i32()); break; // BININT
      case '\x8a': { const n = u8(); i += n; break; } // LONG1
      case 'G': i += 8; break; // BINFLOAT
      case '\x8c': pushStr(str(u8())); break; // SHORT_BINUNICODE
      case 'X': pushStr(str(u32())); break; // BINUNICODE
      case '\x8d': pushStr(str(u64())); break; // BINUNICODE8
      case 'U': str(u8()); break; // SHORT_BINSTRING
      case 'T': str(u32()); break; // BINSTRING
      case 'C': blob(u8()); break; // SHORT_BINBYTES
      case 'B': blob(u32()); break; // BINBYTES
      case '\x8e': blob(u64()); break; // BINBYTES8
      case 'h': u8(); break; // BINGET
      case 'j': u32(); break; // LONG_BINGET
      case 'q': u8(); break; // BINPUT
      case 'r': u32(); break; // LONG_BINPUT
      default: throw new Error(`pickle opcode 0x${op.charCodeAt(0).toString(16)} at ${i - 1} not supported`);
    }
  }
  return out;
}
