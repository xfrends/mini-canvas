/**
 * A .pptx file is a zip of XML files that point at each other through "relationships". This opens
 * one and reads its parts; what they mean is up to the other files of this folder.
 */
import path from 'node:path';
import JSZip from 'jszip';
import { DOMParser } from 'linkedom';

/** A reason the file cannot be imported, in words for the user; `status` is for the API route. */
export class PptxError extends Error {
  constructor(
    message: string,
    public status = 422,
  ) {
    super(message);
  }
}

/** Limits on what a file may unpack to, so that a small file cannot fill the memory. */
const MAX_PARTS = 20_000;
const MAX_UNPACKED = 600 * 1024 * 1024;
const MAX_XML = 40 * 1024 * 1024;

// ---------- XML ----------

export type Node = Element;

/** The name without its prefix: a:off -> off. */
export const nameOf = (node: Node): string => node.nodeName.slice(node.nodeName.indexOf(':') + 1);

/**
 * The children, or those with this name. Where a file offers a newer and an older version of
 * something (mc:AlternateContent), the older one is taken: it is drawn with what every program knows.
 */
export function kids(node: Node | null | undefined, name?: string): Node[] {
  if (!node) return [];
  const all = ([...node.children] as Node[]).flatMap((child) => {
    if (nameOf(child) !== 'AlternateContent') return [child];
    const versions = [...child.children] as Node[];
    const older = versions.find((v) => nameOf(v) === 'Fallback' && v.children.length > 0);
    return kids(older ?? versions.find((v) => nameOf(v) === 'Choice'));
  });
  return name ? all.filter((child) => nameOf(child) === name) : all;
}

/** Follow child names down from a node: kid(shape, 'spPr', 'xfrm'). */
export function kid(node: Node | null | undefined, ...names: string[]): Node | undefined {
  let at: Node | undefined = node ?? undefined;
  for (const name of names) at = kids(at, name)[0];
  return at;
}

export const attr = (node: Node | null | undefined, name: string): string | undefined => node?.getAttribute(name) ?? undefined;
export function num(node: Node | null | undefined, name: string): number | undefined {
  const value = Number.parseFloat(attr(node, name) ?? '');
  return Number.isFinite(value) ? value : undefined;
}
/** true/false attributes are written as 1/0 or true/false. */
export function flag(node: Node | null | undefined, name: string): boolean | undefined {
  const value = attr(node, name);
  return value === undefined ? undefined : value === '1' || value === 'true';
}

// ---------- The package ----------

export interface Relation {
  /** Path of the part in the zip; '' when it is outside the file. */
  target: string;
  /** The last word of its type: "slideLayout", "image", ... */
  type: string;
}

export class Package {
  private xmls = new Map<string, Promise<Node | null>>();
  private relations = new Map<string, Promise<Map<string, Relation>>>();

  private constructor(private zip: JSZip) {}

  static async open(bytes: Uint8Array): Promise<Package> {
    // An old .ppt file, or one with a password, is a different kind of container.
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
      throw new PptxError('This is an old PowerPoint file (.ppt) or one with a password. Save it as .pptx without a password, then import that.', 415);
    }
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new PptxError('This is not a PowerPoint file (.pptx).', 415);
    }
    const files = Object.values(zip.files);
    const unpacked = files.reduce((sum, file) => sum + sizeOf(file), 0);
    if (files.length > MAX_PARTS || unpacked > MAX_UNPACKED) throw new PptxError('This presentation is too large to import.', 413);
    if (!zip.file('ppt/presentation.xml')) throw new PptxError('This is not a PowerPoint file (.pptx).', 415);
    return new Package(zip);
  }

  /** The root element of an XML part; null if it is missing or cannot be read. */
  xml(part: string): Promise<Node | null> {
    let found = this.xmls.get(part);
    if (!found) this.xmls.set(part, (found = this.parse(part)));
    return found;
  }

  private async parse(part: string): Promise<Node | null> {
    const file = this.zip.file(part);
    if (!file || sizeOf(file) > MAX_XML) return null;
    try {
      return new DOMParser().parseFromString(await file.async('string'), 'text/xml').documentElement as unknown as Node;
    } catch {
      return null;
    }
  }

  /** What a part points at, by relationship id. */
  rels(part: string): Promise<Map<string, Relation>> {
    let found = this.relations.get(part);
    if (!found) this.relations.set(part, (found = this.readRels(part)));
    return found;
  }

  private async readRels(part: string): Promise<Map<string, Relation>> {
    const folder = path.posix.dirname(part);
    const root = await this.xml(`${folder}/_rels/${path.posix.basename(part)}.rels`);
    const out = new Map<string, Relation>();
    for (const rel of kids(root, 'Relationship')) {
      const target = attr(rel, 'Target') ?? '';
      const inside = attr(rel, 'TargetMode') !== 'External';
      const full = target.startsWith('/') ? target.slice(1) : path.posix.normalize(`${folder}/${target}`);
      out.set(attr(rel, 'Id') ?? '', { target: inside ? full : '', type: (attr(rel, 'Type') ?? '').split('/').pop()! });
    }
    return out;
  }

  /** The first part of this type that `part` points at. */
  async related(part: string, type: string): Promise<string | undefined> {
    return [...(await this.rels(part)).values()].find((rel) => rel.type === type && rel.target)?.target;
  }

  async bytes(part: string): Promise<Uint8Array | null> {
    return (await this.zip.file(part)?.async('uint8array')) ?? null;
  }
}

/** Unpacked size as the zip's own list gives it (JSZip keeps it out of its types). */
const sizeOf = (file: JSZip.JSZipObject): number => (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
