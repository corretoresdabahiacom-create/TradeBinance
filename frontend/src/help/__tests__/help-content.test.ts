import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HELP_GROUPS, HELP_SECTIONS } from "../helpContent";

const SRC = resolve(__dirname, "../..");

function allTsx(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allTsx(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []
  );
}

describe("central de ajuda", () => {
  it("ids únicos e grupos válidos", () => {
    const ids = HELP_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of HELP_SECTIONS) expect(HELP_GROUPS).toContain(s.group);
  });

  it("todo botão '?' da interface aponta para uma seção que existe", () => {
    const ids = new Set(HELP_SECTIONS.map((s) => s.id));
    const refs: string[] = [];
    for (const f of allTsx(SRC)) {
      const t = readFileSync(f, "utf8");
      for (const m of t.matchAll(/(?:helpId|section)="([a-z0-9-]+)"/g)) refs.push(m[1]);
    }
    expect(refs.length).toBeGreaterThanOrEqual(9);
    for (const r of refs) expect(ids, `seção inexistente: ${r}`).toContain(r);
  });

  it("cada seção usada no app tem conteúdo", () => {
    for (const s of HELP_SECTIONS) {
      expect(s.title.length).toBeGreaterThan(3);
      expect(s.body).toBeTruthy();
    }
  });
});
