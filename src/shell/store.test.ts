import { expect, test } from "bun:test";
import { prefs } from "./store";

test("preferência compartilhada avisa quem assina e ignora valor igual", () => {
  let calls = 0;
  const off = prefs.subscribe("t.density", () => calls++);
  expect(prefs.get("t.density", "comfortable")).toBe("comfortable");
  prefs.set("t.density", "comfortable", "compact");
  prefs.set("t.density", "comfortable", "compact");
  prefs.set<string>("t.density", "comfortable", (d) => (d === "compact" ? "comfortable" : "compact"));
  expect(prefs.get("t.density", "comfortable")).toBe("comfortable");
  expect(calls).toBe(2);
  off();
  prefs.set("t.density", "comfortable", "compact");
  expect(calls).toBe(2);
});
