import { expect, test } from "bun:test";
import { decodeText, formatDuration, hexDump, parseCsv, parseTime } from "./parse";

const bytes = (...n: number[]) => new Uint8Array(n);

test("decodifica UTF-8, UTF-16, Windows-1252 e recusa binário", () => {
  expect(decodeText(new TextEncoder().encode("ação"))).toBe("ação");
  expect(decodeText(new TextEncoder().encode("é").subarray(0, 1))).toBe("");
  expect(decodeText(bytes(0xff, 0xfe, 0x6f, 0, 0x69, 0))).toBe("oi");
  expect(decodeText(bytes(0x61, 0xe7, 0x61, 0x6f))).toBe("açao");
  expect(decodeText(bytes(0x4d, 0x5a, 0, 1))).toBeNull();
});

test("CSV: separador, aspas e limite de linhas", () => {
  expect(parseCsv('a;b\r\n"1;5";"diz ""oi""\nfim"\r\n')).toEqual([["a", "b"], ["1;5", 'diz "oi"\nfim']]);
  expect(parseCsv("a,b,c\n1,,3")).toEqual([["a", "b", "c"], ["1", "", "3"]]);
  expect(parseCsv("a\n".repeat(5), 2)).toHaveLength(2);
  expect(parseCsv("")).toEqual([]);
});

test("hex e duração", () => {
  expect(hexDump(bytes(0x25, 0x50, 0))).toBe(`0000  25 50 00${" ".repeat(17)}%P·`);
  expect(formatDuration(65.4)).toBe("1:05");
  expect(formatDuration(3723)).toBe("1:02:03");
});

test("tempo do corte: mm:ss, h:mm:ss ou segundos", () => {
  expect(["1:30", "1:02:03", "90", "0:05,5"].map(parseTime)).toEqual([90, 3723, 90, 5.5]);
  expect(["", "a", "1:60", "1:2:3:4", "-1", "1:", "1.5:00"].map(parseTime)).toEqual([null, null, null, null, null, null, null]);
});
