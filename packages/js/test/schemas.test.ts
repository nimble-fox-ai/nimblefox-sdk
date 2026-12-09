// The JSON schemas in schemas/ and the examples' manifests that name them. No JSON Schema validator is a dependency, so
// this checks the schemas' form and that each example uses only the keys its schema declares.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const schemas = join(repo, "schemas");
const examples = join(repo, "examples");
const base = "https://raw.githubusercontent.com/nimble-fox-ai/nimblefox-sdk/main/schemas/";
const manifests: Record<string, string> = {
  "nimblefox.json": "nimblefox.schema.json",
  "multiplayer.json": "multiplayer.schema.json",
  "nimblefox-store.json": "nimblefox-store.schema.json",
};

type Schema = { properties?: Record<string, Schema>; $defs?: Record<string, Schema>; items?: Schema; $ref?: string; [key: string]: unknown };
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const keys = (schema: Schema | undefined) => Object.keys(schema?.properties ?? {});

test("schemas: each is JSON with $schema, $id and title, and describes every property", () => {
  for (const name of Object.values(manifests)) {
    const schema: Schema = read(join(schemas, name));
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema", name);
    assert.equal(schema.$id, base + name, name);
    assert.equal(typeof schema.title, "string", name);
    const undescribed: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== "object") return;
      const { properties } = node as Schema;
      for (const [key, value] of Object.entries(properties ?? {})) {
        if (typeof value.description !== "string") undescribed.push(`${at}.${key}`);
        walk(value, `${at}.${key}`);
      }
      for (const [key, value] of Object.entries(node)) if (key !== "properties" && typeof value === "object") walk(value, `${at}/${key}`);
    };
    walk(schema, name);
    assert.deepEqual(undescribed, [], `${name}: properties without a description`);
    // Every $ref points at a definition that exists.
    for (const ref of JSON.stringify(schema).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)) assert.ok(schema.$defs?.[ref[1]], `${name}: $ref ${ref[1]}`);
  }
});

test("examples: their manifests parse, name their schema and use only keys it declares", () => {
  const folders = readdirSync(examples, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(folders.length >= 3);
  let checked = 0;
  for (const { name } of folders) {
    // A Godot example's manifests sit in the folder its web export writes index.html to.
    const godot = existsSync(join(examples, name, "project.godot"));
    const folder = godot ? join(name, "build") : name;
    if (!godot) assert.ok(existsSync(join(examples, folder, "index.html")), `${folder}/index.html`);
    for (const [file, schemaName] of Object.entries(manifests)) {
      const path = join(examples, folder, file);
      if (!existsSync(path)) continue;
      const manifest = read(path);
      const schema: Schema = read(join(schemas, schemaName));
      const at = `${folder}/${file}`;
      assert.equal(manifest.$schema, schema.$id, `${at}: $schema`);
      for (const key of (schema.required as string[] | undefined) ?? []) assert.ok(key in manifest, `${at}: required ${key}`);
      for (const key of Object.keys(manifest)) assert.ok(keys(schema).includes(key), `${at}: ${key} isn't in ${schemaName}`);
      if (file === "multiplayer.json") {
        const mode = schema.$defs!.mode;
        for (const each of manifest.modes) for (const key of Object.keys(each)) assert.ok(keys(mode).includes(key), `${at}: modes[].${key}`);
        assert.match(manifest.sdk, new RegExp((schema.properties!.sdk as { pattern: string }).pattern), `${at}: sdk`);
      }
      if (file === "nimblefox.json" && manifest.social) {
        const board = schema.properties!.social.properties!.leaderboards.items!;
        for (const each of manifest.social.leaderboards ?? []) for (const key of Object.keys(each)) assert.ok(keys(board).includes(key), `${at}: leaderboards[].${key}`);
      }
      checked++;
    }
  }
  assert.ok(checked >= 5, `checked ${checked} manifests`);
});
