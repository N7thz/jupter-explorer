import { expect, test } from "bun:test";
import { checkForm, serverId, serverName } from "./sftp";

const ok = { host: "exemplo.com", port: "", user: "ana", key: "", secret: "x" };

test("nome e id do servidor", () => {
  expect(serverName("ana", "h.com", 22)).toBe("ana@h.com");
  expect(serverName("ana", "h.com", 2222)).toBe("ana@h.com:2222");
  expect(serverId("ana", "h.com", 22)).toBe("ana%40h.com");
});

test("formulário: o que falta", () => {
  expect(checkForm(ok)).toBeNull();
  expect(checkForm({ ...ok, secret: "", key: "C:\\k\\id_rsa" })).toBeNull();
  expect(checkForm({ ...ok, host: " " })).toContain("endereço");
  expect(checkForm({ ...ok, host: "a/b" })).toContain("barras");
  expect(checkForm({ ...ok, port: "70000" })).toContain("porta");
  expect(checkForm({ ...ok, user: "" })).toContain("usuário");
  expect(checkForm({ ...ok, secret: "" })).toContain("senha");
});
