#!/usr/bin/env python3
"""Cross-build the Windows x64 launcher using GNU GCC/binutils on Linux."""

import argparse
import binascii
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
import zlib

BASE = 0x140000000
IMPORT_RVA = 0x9000
RESOURCE_RVA = 0xa000
RELOC_RVA = 0xb000
ALIGN = 0x1000
FILE_ALIGN = 0x200
HERE = Path(__file__).resolve().parent
DLLS = {
    "KERNEL32.dll": """ExitProcess GetModuleHandleW GetEnvironmentVariableW GetFileAttributesW
        CreateDirectoryW GetPrivateProfileStringW WritePrivateProfileStringW""",
    "USER32.dll": """MessageBoxW SetProcessDpiAwarenessContext GetDpiForSystem GetDpiForWindow LoadIconW
        LoadCursorW RegisterClassExW CreateWindowExW ShowWindow DestroyWindow DefWindowProcW PostQuitMessage
        GetMessageW IsDialogMessageW TranslateMessage DispatchMessageW SendMessageW GetWindowTextW
        SetFocus MoveWindow SetWindowPos""",
    "GDI32.dll": "CreateFontW DeleteObject",
    "SHELL32.dll": "ShellExecuteW",
}


def align(value, alignment=ALIGN):
    return (value + alignment - 1) & -alignment


def import_table():
    data = bytearray(20 * (len(DLLS) + 1))
    records = []
    symbols = {}
    for dll, names in DLLS.items():
        names = names.split()
        offsets = []
        for name in names:
            offsets.append(len(data))
            data.extend(b"\0\0" + name.encode("ascii") + b"\0")
            if len(data) % 2:
                data.append(0)
        name_offset = len(data)
        data.extend(dll.encode("ascii") + b"\0")
        records.append((names, offsets, name_offset))
    data.extend(bytes(align(len(data), 8) - len(data)))
    originals = []
    for _, offsets, _ in records:
        originals.append(len(data))
        for offset in offsets:
            data.extend(struct.pack("<Q", IMPORT_RVA + offset))
        data.extend(bytes(8))
    iat_start = len(data)
    for index, (names, offsets, dll_name) in enumerate(records):
        iat = len(data)
        for name, offset in zip(names, offsets):
            symbols[name] = len(data)
            data.extend(struct.pack("<Q", IMPORT_RVA + offset))
        data.extend(bytes(8))
        struct.pack_into("<IIIII", data, index * 20, IMPORT_RVA + originals[index], 0, 0,
                         IMPORT_RVA + dll_name, IMPORT_RVA + iat)
    return bytes(data), symbols, (IMPORT_RVA + iat_start, len(data) - iat_start)


def icon_png():
    size = 64
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            corner_x = max(0, 14 - x, x - 49)
            corner_y = max(0, 14 - y, y - 49)
            alpha = 255 if corner_x ** 2 + corner_y ** 2 <= 14 ** 2 else 0
            mark = (19 <= x <= 26 and 15 <= y <= 45) or (19 <= x <= 44 and 40 <= y <= 46)
            rows.extend((246, 250, 255, alpha) if mark else (94 + y // 4, 97 + x // 6, 223, alpha))

    def chunk(key, value):
        return struct.pack(">I", len(value)) + key + value + struct.pack(">I", binascii.crc32(key + value))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def resources():
    png = icon_png()
    group = struct.pack("<HHHBBBBHHIH", 0, 1, 1, 64, 64, 0, 0, 1, 32, len(png), 1)
    manifest = b"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity name="Lumis.Bot" version="0.3.26.0" processorArchitecture="amd64" type="win32"/>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges>
  <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
  </requestedPrivileges></security></trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
  <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
  <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
  </windowsSettings></application>
</assembly>"""
    entries = [(3, 1, png), (14, 101, group), (24, 1, manifest)]
    data = bytearray(16 + 8 * len(entries))
    struct.pack_into("<H", data, 14, len(entries))
    for idx, (kind, ident, content) in enumerate(entries):
        start = len(data)
        data.extend(bytes(64))
        struct.pack_into("<II",data,16+idx*8,kind,0x80000000|start)
        struct.pack_into("<HII",data,start+14,1,ident,0x80000000|(start+24))
        struct.pack_into("<HII",data,start+38,1,0,start+48)
        struct.pack_into("<IIII",data,start+48,RESOURCE_RVA+len(data),len(content),0,0)
        data.extend(content)
        data.extend(bytes(align(len(data),4)-len(data)))
    return bytes(data)


def run(*args):
    subprocess.run(args, check=True)


def elf_sections(directory, imports, symbols):
    work = Path(directory)
    source = work / "imports.s"
    binary = work / "imports.bin"
    binary.write_bytes(imports)
    source.write_text(
        '.section .imports,"aw"\nimports_begin:\n.incbin "' + str(binary) + '"\n' +
        "\n".join(f".globl win_{name}\n.set win_{name}, imports_begin + {offset}" for name, offset in symbols.items()) + "\n"
    )
    script = work / "link.ld"
    script.write_text(f"""
ENTRY(entry)
SECTIONS {{
  .text {BASE + 0x1000:#x} : {{ *(.text .text.*) }}
  .rdata ALIGN(4096) : {{ *(.rodata .rodata.*) }}
  .data ALIGN(4096) : {{ *(.data .data.*) *(.bss .bss.* COMMON) BYTE(0) }}
  .imports {BASE + IMPORT_RVA:#x} : {{ *(.imports) }}
  /DISCARD/ : {{ *(.comment .note* .eh_frame*) }}
}}
""")
    obj, imp, linked = (str(work / name) for name in ("launcher.o", "imports.o", "launcher.elf"))
    run("gcc", "-c", "-Os", "-Wall", "-Wextra", "-Werror", "-fshort-wchar", "-mabi=ms", "-mno-red-zone",
        "-fno-stack-protector", "-fno-unwind-tables", "-fno-asynchronous-unwind-tables", "-ffreestanding",
        "-fpie", "-fno-tree-loop-distribute-patterns", "-fstack-clash-protection", str(HERE / "launcher.c"), "-o", obj)
    run("as", "--64", str(source), "-o", imp)
    run("ld", "-T", str(script), "-z", "noexecstack", "--no-undefined", "-o", linked, obj, imp)
    sections = subprocess.check_output(("objdump", "-h", linked), text=True).splitlines()
    flags = {".text": 0x60000020, ".rdata": 0x40000040, ".data": 0xc0000040, ".imports": 0xc0000040}
    mapped = []
    for row in sections:
        columns = row.split()
        if len(columns) < 7 or columns[1] not in flags:
            continue
        name = columns[1]
        output = work / (name + ".bin")
        run("objcopy", "--dump-section", f"{name}={output}", linked, str(work / "copy.elf"))
        mapped.append((name, int(columns[3], 16) - BASE, output.read_bytes(), flags[name]))
    entry_line = next(row for row in subprocess.check_output(("nm", linked), text=True).splitlines() if row.endswith(" T entry"))
    return mapped, int(entry_line.split()[0], 16) - BASE


def pe(sections, entry, directories):
    dos = bytearray(0x80)
    dos[:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3c, len(dos))
    opt = bytearray(240)
    headers = align(len(dos) + 24 + len(opt) + 40 * len(sections), FILE_ALIGN)
    struct.pack_into("<HBBIIIIIQ", opt, 0, 0x20b, 1, 0,
                     sum(align(len(data), FILE_ALIGN) for _, _, data, flag in sections if flag & 0x20),
                     sum(align(len(data), FILE_ALIGN) for _, _, data, flag in sections if flag & 0x40),
                     0, entry, 0x1000, BASE)
    struct.pack_into("<IIHHHHHHIIIIHHQQQQII", opt, 32,
                     ALIGN, FILE_ALIGN, 10, 0, 0, 0, 10, 0, 0,
                     max(align(address + len(data)) for _, address, data, _ in sections), headers, 0,
                     2, 0x8160, 0x200000, 0x10000, 0x100000, 0x1000, 0, 16)
    for index, addr, length in directories:
        struct.pack_into("<II", opt, 112 + index * 8, addr, length)
    header = dos + b"PE\0\0" + struct.pack("<HHIIIHH", 0x8664, len(sections), 0, 0, 0, len(opt), 0x22) + opt
    blocks = []
    offset = headers
    for name, address, data, flag in sections:
        padded = data.ljust(align(len(data), FILE_ALIGN), b"\0")
        header += struct.pack("<8sIIIIIIHHI", name.encode("ascii"), len(data), address,
                              len(padded), offset, 0, 0, 0, 0, flag)
        blocks.append(padded)
        offset += len(padded)
    return bytes(header).ljust(headers, b"\0") + b"".join(blocks)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    imports, symbols, iat = import_table()
    with TemporaryDirectory() as temp:
        sections, entry = elf_sections(temp, imports, symbols)
    resource = resources()
    # All references in the compiled code are RIP-relative. An ABSOLUTE-only
    # relocation block lets the loader map this PE at an alternate base.
    reloc = struct.pack("<IIHH", 0x1000, 12, 0, 0)
    sections += [(".rsrc", RESOURCE_RVA, resource, 0x40000040),
                 (".reloc", RELOC_RVA, reloc, 0x42000040)]
    for a, b in zip(sections, sections[1:]):
        if align(a[1] + len(a[2])) > b[1]:
            raise ValueError(f"Overlapping PE sections: {a[0]}, {b[0]}")
    args.output.write_bytes(pe(sections, entry, [
        (1, IMPORT_RVA, 20*(len(DLLS)+1)), (2, RESOURCE_RVA, len(resource)),
        (5, RELOC_RVA, len(reloc)), (12, *iat),
    ]))


if __name__ == "__main__":
    main()
