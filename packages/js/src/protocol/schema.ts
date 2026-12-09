// The schema language: parsing with no free `string` type, the canonical form and its SHA-256
// `schemaHash`, value validation, and the schema-driven binary codec (levels 2–3, little-endian).
import { sha256Hex } from "./sha256.ts";
import { ID_RE, PROTO_KEYS } from "./util.ts";

/** A canonical type string (`int(0,100)`, `vec2`, …) or a container. */
export type SchemaNode = string | { array: SchemaNode; max: number } | { map: SchemaNode; max: number } | { object: SchemaFields };
export type SchemaFields = Record<string, SchemaNode>;

export type Schema = {
  format: 1;
  lists?: Record<string, string[]>;
  constants?: Record<string, number | boolean>;
  shared?: SchemaFields;
  player?: SchemaFields;
  private?: SchemaFields;
  inputs?: SchemaFields;
  state?: SchemaFields;
  events?: Record<string, SchemaFields>;
  rpcs?: Record<string, { req: SchemaFields; res: SchemaFields }>;
  movement?: { model: string; params: Record<string, number> };
};

export type SchemaErrorCode =
  | "free_string"
  | "unknown_type"
  | "bad_type"
  | "unknown_list"
  | "bad_name"
  | "unknown_block"
  | "bad_format"
  | "bad_constant"
  | "bad_list"
  | "bad_block"
  | "bad_movement";

export type SchemaError = { code: SchemaErrorCode; path: string };

export type ParseResult = { ok: true; schema: Schema; canonical: string; hash: string } | { ok: false; errors: SchemaError[] };

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const BLOCKS = ["format", "lists", "constants", "shared", "player", "private", "inputs", "state", "events", "rpcs", "movement"];
export const FIELD_BLOCKS = ["shared", "player", "private", "inputs", "state"] as const;
export const MOVEMENT_PARAMS: Record<string, string[]> = {
  TopDown2D: ["maxSpeed", "accel", "decel"],
  Platformer2D: ["maxSpeed", "accel", "decel", "gravity", "jumpSpeed", "maxFallSpeed"],
  Walker3D: ["maxSpeed", "accel", "decel", "gravity", "jumpSpeed", "maxFallSpeed"],
  ArcadeCar: ["maxSpeed", "maxReverseSpeed", "accel", "brake", "drag", "turnRate"],
};

function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const sameKeys = (o: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(o, k));
};

/** Containers (array, map, object) a type may nest. */
const MAX_TYPE_DEPTH = 16;
/** Reserved words of C# and of TS/JS (strict mode included): every schema name becomes an identifier. */
const RESERVED = new Set(
  `abstract as base bool break byte case catch char checked class const continue decimal default delegate do double
  else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is
  lock long namespace new null object operator out override params private protected public readonly ref return sbyte
  sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe
  ushort using virtual void volatile while await debugger delete export extends function import instanceof let package
  super var with yield`.split(/\s+/),
);
/** Names the generated C# uses in expressions inside a struct class; a member of that name would hide them. */
const CS_EXPRESSION_NAMES = ["System"];
/**
 * Members every C# class inherits from `object`: a field, constant or list of that name hides one (CS0108, a warning
 * that fails a Unity project treating warnings as errors). `Finalize` and enum members of these names compile cleanly.
 */
const CS_OBJECT_MEMBERS = ["Equals", "GetHashCode", "GetType", "ToString", "MemberwiseClone", "ReferenceEquals"];

/** `gen`'s PascalCase: split on `_`, drop empty parts, upper-case each part's first letter. */
export const pascal = (name: string) =>
  name
    .split("_")
    .filter((p) => p !== "")
    .map((p) => p.slice(0, 1).toUpperCase() + p.slice(1))
    .join("");

/** What every generated identifier needs: a PascalCase form that isn't empty and doesn't start with a digit. */
const identOk = (name: string) => /^[A-Za-z]/.test(pascal(name));
const nameOk = (name: string) => NAME_RE.test(name) && !RESERVED.has(name) && !PROTO_KEYS.includes(name) && identOk(name);

/** The fewest bytes a value of this type takes on the wire: 0 only for an object whose fields all take 0. */
function minSize(node: SchemaNode): number {
  if (typeof node !== "string" && "object" in node) return Object.values(node.object).reduce((n, f) => n + minSize(f), 0);
  return 1;
}

const isObjectNode = (n: SchemaNode): n is { object: SchemaFields } => typeof n !== "string" && "object" in n;
const innerOf = (n: SchemaNode): SchemaNode => (n as { array?: SchemaNode; map?: SchemaNode }).array ?? (n as { map: SchemaNode }).map;

/** Every top-level struct `gen` emits, in emission order. */
export function topTypes(schema: Schema): [string, SchemaFields][] {
  const out: [string, SchemaFields][] = [];
  for (const [block, name] of [
    ["shared", "Shared"],
    ["player", "PlayerState"],
    ["private", "Private"],
    ["inputs", "Inputs"],
    ["state", "State"],
  ] as const) {
    const fields = schema[block];
    if (fields) out.push([name, fields]);
  }
  for (const ev of Object.keys(schema.events ?? {}).sort()) out.push([`${pascal(ev)}Event`, schema.events![ev]]);
  for (const rpc of Object.keys(schema.rpcs ?? {}).sort()) {
    out.push([`${pascal(rpc)}Req`, schema.rpcs![rpc].req]);
    out.push([`${pascal(rpc)}Res`, schema.rpcs![rpc].res]);
  }
  return out;
}

/** Every struct, each followed by its nested structs depth-first in field order (`<Owner><Field>`, `Item` inside containers). */
export function allTypes(schema: Schema): [string, SchemaFields][] {
  const out: [string, SchemaFields][] = [];
  const nested = (base: string, node: SchemaNode) => {
    if (typeof node === "string") return;
    if (isObjectNode(node)) visit(base, node.object);
    else nested(`${base}Item`, innerOf(node));
  };
  const visit = (name: string, fields: SchemaFields) => {
    out.push([name, fields]);
    for (const k of Object.keys(fields).sort()) nested(name + pascal(k), fields[k]);
  };
  for (const [name, fields] of topTypes(schema)) visit(name, fields);
  return out;
}

/** The enum a field declares, looking through arrays and maps (not into objects, which declare their own). */
export function innerEnum(node: SchemaNode): string | undefined {
  while (typeof node !== "string" && !isObjectNode(node)) node = innerOf(node);
  return typeof node === "string" && node.startsWith("enum[") ? node : undefined;
}

/** The struct type names a field of this type makes its class refer to. */
function structRefs(base: string, node: SchemaNode): string[] {
  if (typeof node === "string") return [];
  if (isObjectNode(node)) return [base];
  return structRefs(`${base}Item`, innerOf(node));
}

class Parser {
  errors: SchemaError[] = [];
  lists: Record<string, string[]> = {};

  err(code: SchemaErrorCode, path: string): undefined {
    this.errors.push({ code, path });
    return undefined;
  }

  type(t: unknown, path: string, depth = 0): SchemaNode | undefined {
    if (typeof t === "string") {
      // Whitespace at the ends and next to ( ) [ ] , doesn't count; any other whitespace is an error.
      const s = t.trim().replace(/\s*([()[\],])\s*/g, "$1");
      const name = /^[a-z0-9]+/.exec(s)?.[0] ?? "";
      const rest = s.slice(name.length);
      if (name === "string" || name === "text") return this.err("free_string", path);
      if (/\s/.test(s)) return this.err("bad_type", path);
      switch (name) {
        case "bool":
        case "vec2":
        case "vec3":
        case "quat":
        case "id":
          return rest === "" ? s : this.err("bad_type", path);
        case "int": {
          const m = /^\((-?[0-9]+),(-?[0-9]+)\)$/.exec(rest);
          if (!m) return this.err("bad_type", path);
          const lo = Number(m[1]);
          const hi = Number(m[2]);
          if (!(INT32_MIN <= lo && lo <= hi && hi <= INT32_MAX)) return this.err("bad_type", path);
          return `int(${lo},${hi})`;
        }
        case "float": {
          const m = /^\(([0-9]+(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)\)$/.exec(rest);
          if (!m) return this.err("bad_type", path);
          const p = Number(m[1]);
          if (!(Number.isFinite(p) && p > 0)) return this.err("bad_type", path);
          return `float(${String(p)})`;
        }
        case "enum": {
          const m = /^\[(.*)\]$/.exec(rest);
          const members = m && m[1] !== "" ? m[1].split(",") : [];
          if (members.length < 1 || members.length > 256 || new Set(members).size !== members.length || !members.every((x) => NAME_RE.test(x)))
            return this.err("bad_type", path);
          // Members become C# enum members: each needs an identifier, distinct after PascalCase.
          if (!members.every(identOk) || new Set(members.map(pascal)).size !== members.length) return this.err("bad_type", path);
          return `enum[${members.join(",")}]`;
        }
        case "preset": {
          const m = /^\(([A-Za-z_][A-Za-z0-9_]{0,63})\)$/.exec(rest);
          if (!m) return this.err("bad_type", path);
          if (!Object.hasOwn(this.lists, m[1])) return this.err("unknown_list", path);
          return `preset(${m[1]})`;
        }
        case "bytes": {
          const m = /^\(([0-9]+)\)$/.exec(rest);
          const n = m ? Number(m[1]) : 0;
          if (!(n >= 1 && n <= 16384)) return this.err("bad_type", path);
          return `bytes(${n})`;
        }
      }
      return this.err("unknown_type", path);
    }
    if (isRecord(t)) {
      if (depth >= MAX_TYPE_DEPTH) return this.err("bad_type", path);
      for (const kind of ["array", "map"] as const) {
        if (sameKeys(t, [kind, "max"])) {
          const max = t.max;
          if (!(typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= 65535)) return this.err("bad_type", path);
          const inner = this.type(t[kind], `${path}[]`, depth + 1);
          if (inner === undefined) return undefined;
          // An element that takes no bytes would let a count allocate without reading input.
          if (minSize(inner) === 0) return this.err("bad_type", path);
          return kind === "array" ? { array: inner, max } : { map: inner, max };
        }
      }
      if (sameKeys(t, ["object"]) && isRecord(t.object)) {
        const inner = this.fields(t.object, path, depth + 1);
        if (inner === undefined) return undefined;
        // An object type that takes no bytes is refused wherever it is a type, so every object a decoder allocates
        // consumed input. Whole bodies (blocks, events, rpc req/res) may be empty: they aren't types.
        if (minSize({ object: inner }) === 0) return this.err("bad_type", path);
        return { object: inner };
      }
    }
    return this.err("bad_type", path);
  }

  fields(obj: unknown, path: string, depth = 0): SchemaFields | undefined {
    if (!isRecord(obj)) return this.err("bad_block", path);
    const out: SchemaFields = {};
    let ok = true;
    const seen = new Set<string>();
    for (const [k, v] of Object.entries(obj)) {
      const p = path ? `${path}.${k}` : k;
      if (!nameOk(k) || seen.has(pascal(k))) {
        this.err("bad_name", p);
        ok = false;
        continue;
      }
      seen.add(pascal(k));
      const t = this.type(v, p, depth);
      if (t === undefined) ok = false;
      else out[k] = t;
    }
    return ok ? out : undefined;
  }

  schema(raw: unknown): Schema | undefined {
    if (!isRecord(raw)) return this.err("bad_format", "");
    for (const k of Object.keys(raw)) if (!BLOCKS.includes(k)) this.err("unknown_block", k);
    if (raw.format !== 1) this.err("bad_format", "format");
    const out: Schema = { format: 1 };
    if (raw.lists !== undefined) {
      if (!isRecord(raw.lists)) this.err("bad_block", "lists");
      else {
        out.lists = {};
        // C# NetLists.<Pascal>: distinct, and neither the class's name nor a member inherited from object.
        const seen = new Set(["NetLists", ...CS_OBJECT_MEMBERS]);
        for (const [name, values] of Object.entries(raw.lists)) {
          if (!nameOk(name) || seen.has(pascal(name))) this.err("bad_name", `lists.${name}`);
          else if (
            !Array.isArray(values) ||
            values.length < 1 ||
            values.length > 65536 ||
            !values.every((v) => typeof v === "string" && ID_RE.test(v)) ||
            new Set(values).size !== values.length
          )
            this.err("bad_list", `lists.${name}`);
          else {
            seen.add(pascal(name));
            out.lists[name] = [...values];
            this.lists[name] = [...values];
          }
        }
      }
    }
    if (raw.constants !== undefined) {
      if (!isRecord(raw.constants)) this.err("bad_block", "constants");
      else {
        out.constants = {};
        for (const [name, v] of Object.entries(raw.constants)) {
          if (!nameOk(name) || name === "NetConst" || CS_OBJECT_MEMBERS.includes(name)) this.err("bad_name", `constants.${name}`);
          else if (typeof v === "boolean" || isNumber(v)) out.constants[name] = v;
          else this.err("bad_constant", `constants.${name}`);
        }
      }
    }
    for (const block of FIELD_BLOCKS) {
      if (raw[block] === undefined) continue;
      const f = this.fields(raw[block], block);
      if (f !== undefined) out[block] = f;
    }
    if (raw.events !== undefined) {
      if (!isRecord(raw.events)) this.err("bad_block", "events");
      else {
        const events: Record<string, SchemaFields> = {};
        for (const [name, body] of Object.entries(raw.events)) {
          if (!nameOk(name)) {
            this.err("bad_name", `events.${name}`);
            continue;
          }
          const f = this.fields(body, `events.${name}`);
          if (f !== undefined) events[name] = f;
        }
        out.events = events;
      }
    }
    if (raw.rpcs !== undefined) {
      if (!isRecord(raw.rpcs)) this.err("bad_block", "rpcs");
      else {
        const rpcs: Record<string, { req: SchemaFields; res: SchemaFields }> = {};
        for (const [name, body] of Object.entries(raw.rpcs)) {
          if (!nameOk(name)) {
            this.err("bad_name", `rpcs.${name}`);
            continue;
          }
          if (!isRecord(body) || !sameKeys(body, ["req", "res"])) {
            this.err("bad_block", `rpcs.${name}`);
            continue;
          }
          const reqFields = this.fields(body.req, `rpcs.${name}.req`);
          const resFields = this.fields(body.res, `rpcs.${name}.res`);
          if (reqFields !== undefined && resFields !== undefined) rpcs[name] = { req: reqFields, res: resFields };
        }
        out.rpcs = rpcs;
      }
    }
    if (raw.movement !== undefined) {
      const mv = raw.movement;
      const params = isRecord(mv) && typeof mv.model === "string" && Object.hasOwn(MOVEMENT_PARAMS, mv.model) ? MOVEMENT_PARAMS[mv.model] : undefined;
      if (isRecord(mv) && sameKeys(mv, ["model", "params"]) && params && isRecord(mv.params) && sameKeys(mv.params, params) && Object.values(mv.params).every(isNumber))
        out.movement = { model: mv.model as string, params: { ...(mv.params as Record<string, number>) } };
      else this.err("bad_movement", "movement");
    }
    if (this.errors.length === 0) this.generatedNames(out);
    return this.errors.length ? undefined : out;
  }

  /** Refuses a schema whose generated TS or C# would declare one name twice. */
  generatedNames(schema: Schema) {
    const types = allTypes(schema);
    const names = types.map(([n]) => n);
    for (const n of [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].sort()) this.err("bad_name", n);
    for (const [name, fields] of types) {
      const members = ["Read", "Write"];
      const used = new Set([...CS_EXPRESSION_NAMES, ...CS_OBJECT_MEMBERS]);
      for (const k of Object.keys(fields)) {
        members.push(pascal(k));
        if (innerEnum(fields[k])) members.push(`${pascal(k)}Enum`);
        for (const r of structRefs(name + pascal(k), fields[k])) used.add(r);
      }
      const clash = members.find((m, i) => m === name || used.has(m) || members.indexOf(m) !== i);
      if (clash !== undefined) this.err("bad_name", `${name}.${clash}`);
    }
  }
}

/** JSON with sorted object keys and no whitespace; numbers and strings as JSON.stringify writes them. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export function parseSchema(raw: unknown): ParseResult {
  const parser = new Parser();
  let schema: Schema | undefined;
  try {
    schema = parser.schema(raw);
  } catch {
    // The depth limit bounds recursion; this is a last guard for inputs no JSON parser makes (getters, proxies).
    return { ok: false, errors: [...parser.errors, { code: "bad_format", path: "" }] };
  }
  if (!schema) return { ok: false, errors: parser.errors };
  const canonical = canonicalJson(schema);
  return { ok: true, schema, canonical, hash: sha256Hex(canonical) };
}

// ---------- values ----------

/** The node at a value path: `inputs`, `shared.<key>…`, `events.<name>`, `rpcs.<name>.req|res`. */
export function resolvePath(schema: Schema, path: string): SchemaNode | undefined {
  const segs = path.split(".");
  let node: SchemaNode | undefined;
  let rest: string[];
  const head = segs[0];
  if ((FIELD_BLOCKS as readonly string[]).includes(head)) {
    const fields = schema[head as (typeof FIELD_BLOCKS)[number]];
    node = fields && { object: fields };
    rest = segs.slice(1);
  } else if (head === "events" && segs.length >= 2) {
    const fields = schema.events && Object.hasOwn(schema.events, segs[1]) ? schema.events[segs[1]] : undefined;
    node = fields && { object: fields };
    rest = segs.slice(2);
  } else if (head === "rpcs" && segs.length >= 3 && (segs[2] === "req" || segs[2] === "res")) {
    const rpc = schema.rpcs && Object.hasOwn(schema.rpcs, segs[1]) ? schema.rpcs[segs[1]] : undefined;
    node = rpc && { object: rpc[segs[2] as "req" | "res"] };
    rest = segs.slice(3);
  } else return undefined;
  for (const s of rest) {
    if (node === undefined || typeof node === "string" || !("object" in node) || !Object.hasOwn(node.object, s)) return undefined;
    node = node.object[s];
  }
  return node;
}

/** A canonical type string, compiled. */
type Simple =
  | { t: "bool" | "vec2" | "vec3" | "quat" | "id" }
  | { t: "int"; lo: number; hi: number; width: number }
  | { t: "float"; p: number }
  | { t: "enum"; members: string[] }
  | { t: "preset"; n: number; width: number }
  | { t: "bytes"; max: number };

const VEC: Record<string, ("x" | "y" | "z" | "w")[]> = { vec2: ["x", "y"], vec3: ["x", "y", "z"], quat: ["x", "y", "z", "w"] };
const intWidth = (lo: number, hi: number) => (hi - lo <= 0xff ? 1 : hi - lo <= 0xffff ? 2 : 4);

/**
 * Compiled type strings (the encoders look every leaf up), cached per schema, so a schema's types are
 * released with it (a process-wide cache grew with every distinct schema). Schemas are never
 * changed.
 */
const simpleCache = new WeakMap<Schema, Map<string, Simple>>();

function simple(schema: Schema, node: string): Simple {
  let cache = simpleCache.get(schema);
  if (!cache) simpleCache.set(schema, (cache = new Map()));
  let s = cache.get(node);
  if (!s) cache.set(node, (s = compileSimple(schema, node)));
  return s;
}

function compileSimple(schema: Schema, node: string): Simple {
  let m: RegExpExecArray | null;
  if ((m = /^int\((-?[0-9]+),(-?[0-9]+)\)$/.exec(node))) {
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    return { t: "int", lo, hi, width: intWidth(lo, hi) };
  }
  if ((m = /^float\((.*)\)$/.exec(node))) return { t: "float", p: Number(m[1]) };
  if ((m = /^enum\[(.*)\]$/.exec(node))) return { t: "enum", members: m[1].split(",") };
  if ((m = /^preset\((.*)\)$/.exec(node))) {
    const n = schema.lists?.[m[1]]?.length ?? 0;
    return { t: "preset", n, width: intWidth(0, n - 1) };
  }
  if ((m = /^bytes\(([0-9]+)\)$/.exec(node))) return { t: "bytes", max: Number(m[1]) };
  if (node === "bool" || node === "vec2" || node === "vec3" || node === "quat" || node === "id") return { t: node };
  throw new TypeError(`unknown type ${node}`);
}

const quantize = (v: number, p: number) => Math.floor(v / p + 0.5);

/** Whether `v` is a whole value of `node` (exported for the level-2 payloads, payload.ts). */
export function valid(schema: Schema, node: SchemaNode, v: unknown): boolean {
  if (typeof node === "string") return validLeaf(simple(schema, node), v);
  if ("array" in node) return Array.isArray(v) && v.length <= node.max && v.every((x) => valid(schema, node.array, x));
  if ("map" in node)
    return isRecord(v) && Object.keys(v).length <= node.max && Object.entries(v).every(([k, x]) => ID_RE.test(k) && !PROTO_KEYS.includes(k) && valid(schema, node.map, x));
  const fields = node.object;
  return isRecord(v) && sameKeys(v, Object.keys(fields)) && Object.keys(fields).every((k) => valid(schema, fields[k], v[k]));
}

function validLeaf(s: Simple, v: unknown): boolean {
  {
    switch (s.t) {
      case "bool":
        return typeof v === "boolean";
      case "int":
        return typeof v === "number" && Number.isInteger(v) && v >= s.lo && v <= s.hi;
      case "float": {
        if (!isNumber(v)) return false;
        const q = quantize(v, s.p);
        return q >= INT32_MIN && q <= INT32_MAX;
      }
      case "vec2":
      case "vec3":
      case "quat":
        return isRecord(v) && sameKeys(v, VEC[s.t]) && VEC[s.t].every((c) => isNumber(v[c]) && Number.isFinite(Math.fround(v[c] as number)));
      case "enum":
        return typeof v === "string" && s.members.includes(v);
      case "id":
        return typeof v === "string" && ID_RE.test(v);
      case "preset":
        return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < s.n;
      case "bytes":
        return v instanceof Uint8Array && v.length <= s.max;
    }
  }
}

/** Objects need exactly their fields: an extra field is invalid, which is how a smuggled free string is refused. */
export function validateValue(schema: Schema, path: string, value: unknown): { ok: boolean } {
  const node = resolvePath(schema, path);
  return { ok: node !== undefined && valid(schema, node, value) };
}

const F32 = new DataView(new ArrayBuffer(4));

/** A growable byte buffer: `buf` holds `length` bytes; `bytes` is a view of them. */
export class Writer {
  buf = new Uint8Array(64);
  length = 0;
  get bytes(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }
  room(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(this.buf.subarray(0, this.length));
    this.buf = grown;
  }
  u8(b: number) {
    if (this.length === this.buf.length) this.room(1);
    this.buf[this.length++] = b & 0xff;
  }
  uint(u: number, width: number) {
    this.room(width);
    for (let i = 0; i < width; i++) this.buf[this.length++] = Math.floor(u / 2 ** (8 * i)) & 0xff;
  }
  varuint(n: number) {
    while (n > 0x7f) {
      this.u8((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    this.u8(n);
  }
  f32(v: number) {
    F32.setFloat32(0, v, true);
    this.room(4);
    for (let i = 0; i < 4; i++) this.buf[this.length++] = F32.getUint8(i);
  }
  append(bytes: Uint8Array) {
    this.room(bytes.length);
    this.buf.set(bytes, this.length);
    this.length += bytes.length;
  }
}

/**
 * An object node's field names in name order, computed once per node (schemas are never changed) and frozen, so a
 * stray mutation throws instead of changing every later encoding.
 */
const namesCache = new WeakMap<object, readonly string[]>();
export function sortedFields(fields: SchemaFields): readonly string[] {
  let names = namesCache.get(fields);
  if (!names) namesCache.set(fields, (names = Object.freeze(Object.keys(fields).sort())));
  return names;
}

const sortedKeys = (o: Record<string, unknown>) => Object.keys(o).sort();

export function write(schema: Schema, node: SchemaNode, v: unknown, w: Writer): void {
  if (typeof node === "string") return writeLeaf(simple(schema, node), v, w);
  if ("array" in node) {
    const items = v as unknown[];
    w.varuint(items.length);
    for (const x of items) write(schema, node.array, x, w);
    return;
  }
  if ("map" in node) {
    const map = v as Record<string, unknown>;
    const keys = sortedKeys(map);
    w.varuint(keys.length);
    for (const k of keys) {
      write(schema, "id", k, w);
      write(schema, node.map, map[k], w);
    }
    return;
  }
  for (const k of sortedFields(node.object)) write(schema, node.object[k], (v as Record<string, unknown>)[k], w);
}

/** A leaf `node`, checked and written with one type lookup; throws for a value that isn't one. */
export function writeValidLeaf(schema: Schema, node: string, v: unknown, w: Writer): void {
  const s = simple(schema, node);
  if (!validLeaf(s, v)) throw new TypeError("value doesn't match the schema");
  writeLeaf(s, v, w);
}

function writeLeaf(s: Simple, v: unknown, w: Writer): void {
  {
    switch (s.t) {
      case "bool":
        return w.u8(v ? 1 : 0);
      case "int":
        return w.uint((v as number) - s.lo, s.width);
      case "float": {
        const q = quantize(v as number, s.p);
        return w.varuint(((q << 1) ^ (q >> 31)) >>> 0);
      }
      case "vec2":
      case "vec3":
      case "quat":
        for (const c of VEC[s.t]) w.f32((v as Record<string, number>)[c]);
        return;
      case "enum":
        return w.u8(s.members.indexOf(v as string));
      case "id": {
        const id = v as string;
        w.u8(id.length);
        for (let i = 0; i < id.length; i++) w.u8(id.charCodeAt(i));
        return;
      }
      case "preset":
        return w.uint(v as number, s.width);
      case "bytes": {
        const b = v as Uint8Array;
        w.varuint(b.length);
        w.append(b);
        return;
      }
    }
  }
}

/** Encodes a valid value; throws for an invalid one. */
export function encodeValue(schema: Schema, path: string, value: unknown): Uint8Array {
  const node = resolvePath(schema, path);
  if (node === undefined) throw new RangeError(`no schema node at ${path}`);
  if (!valid(schema, node, value)) throw new TypeError(`invalid value for ${path}`);
  const w = new Writer();
  write(schema, node, value, w);
  return w.bytes.slice();
}

export class Invalid extends Error {}

export class Reader {
  pos = 0;
  buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  take(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) throw new Invalid("truncated");
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  uint(width: number): number {
    const b = this.take(width);
    let u = 0;
    for (let i = width - 1; i >= 0; i--) u = u * 256 + b[i];
    return u;
  }
  get remaining(): number {
    return this.buf.length - this.pos;
  }
  /** A container's count: at most `max`, and never more than the bytes left, since every element takes one or more. */
  count(max: number): number {
    const n = this.varuint();
    if (n > max) throw new Invalid("count over max");
    if (n > this.remaining) throw new Invalid("count over the remaining bytes");
    return n;
  }
  varuint(): number {
    let result = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.take(1)[0];
      result += (b & 0x7f) * 2 ** (7 * i);
      if (!(b & 0x80)) {
        if (i > 0 && b === 0) throw new Invalid("non-minimal varint");
        if (result > 0xffffffff) throw new Invalid("varint over u32");
        return result;
      }
    }
    throw new Invalid("varint too long");
  }
}

export function read(schema: Schema, node: SchemaNode, r: Reader): unknown {
  if (typeof node === "string") {
    const s = simple(schema, node);
    switch (s.t) {
      case "bool": {
        const b = r.take(1)[0];
        if (b > 1) throw new Invalid("bool");
        return b === 1;
      }
      case "int": {
        const u = r.uint(s.width);
        if (u > s.hi - s.lo) throw new Invalid("int range");
        return s.lo + u;
      }
      case "float": {
        const u = r.varuint();
        return ((u >>> 1) ^ -(u & 1)) * s.p;
      }
      case "vec2":
      case "vec3":
      case "quat": {
        const out: Record<string, number> = {};
        for (const c of VEC[s.t]) {
          const b = r.take(4);
          const x = new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true);
          if (!Number.isFinite(x)) throw new Invalid("not finite");
          out[c] = x;
        }
        return out;
      }
      case "enum": {
        const i = r.take(1)[0];
        if (i >= s.members.length) throw new Invalid("enum");
        return s.members[i];
      }
      case "id": {
        const n = r.take(1)[0];
        const id = String.fromCharCode(...r.take(n));
        if (!ID_RE.test(id)) throw new Invalid("id");
        return id;
      }
      case "preset": {
        const u = r.uint(s.width);
        if (u >= s.n) throw new Invalid("preset");
        return u;
      }
      case "bytes": {
        const n = r.varuint();
        if (n > s.max) throw new Invalid("bytes max");
        return r.take(n).slice();
      }
    }
  }
  if ("array" in node) {
    const n = r.count(node.max);
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) out.push(read(schema, node.array, r));
    return out;
  }
  if ("map" in node) {
    const n = r.count(node.max);
    const out: Record<string, unknown> = {};
    let previous: string | undefined;
    for (let i = 0; i < n; i++) {
      const k = read(schema, "id", r) as string;
      if (PROTO_KEYS.includes(k)) throw new Invalid("prototype key");
      if (previous !== undefined && !(previous < k)) throw new Invalid("map key order");
      previous = k;
      out[k] = read(schema, node.map, r);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const k of sortedKeys(node.object)) out[k] = read(schema, node.object[k], r);
  return out;
}

/** Decodes bytes; refuses anything but the one encoding of a valid value (no trailing bytes, keys in order). */
export function decodeValue(schema: Schema, path: string, bytes: Uint8Array): { ok: true; value: unknown } | { ok: false; detail?: string } {
  const node = resolvePath(schema, path);
  if (node === undefined) return { ok: false, detail: `no schema node at ${path}` };
  const r = new Reader(bytes);
  try {
    const value = read(schema, node, r);
    if (r.pos !== bytes.length) return { ok: false, detail: "trailing bytes" };
    return { ok: true, value };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, detail: e.message };
    throw e;
  }
}
