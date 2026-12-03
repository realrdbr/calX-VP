import { parseXml, serializeXml, xmlNode, type XmlNode } from './xml';

export function prettyxml(element: XmlNode | string): string {
  const parsed = typeof element === 'string' ? parseXml(element) : element;
  return `<?xml version="1.0" ?>\n${serializeXml(parsed)}\n`;
}

export function natural_sort_key(value: string): Array<number | string> {
  return (value.match(/\d+|\D+/g) ?? []).map(part => /^\d+$/.test(part) ? Number(part) : part.toLowerCase());
}

export function find(element: XmlNode, path: string, mode: 'text'): string;
export function find(element: XmlNode, path: string, mode: 'attrib'): Record<string, string>;
export function find(element: XmlNode, path: string, mode: 'text' | 'attrib'): string | Record<string, string> {
  let node: XmlNode | undefined = element;
  for (const piece of path.split('/')) node = node?.children.find(item => item.name === piece);
  if (mode === 'text') return node?.text ?? '';
  if (mode === 'attrib') return node?.attributes ?? {};
  throw new RangeError('Invalid find mode');
}

export function ElementBuilder(tag: string, value?: unknown, attributes: Record<string, string> = {}, children: Array<XmlNode | null | undefined> = []): XmlNode {
  return xmlNode(tag, value, attributes, children.filter((item): item is XmlNode => item != null));
}

export class SelectionProxy<T> implements Iterable<T> {
  constructor(private readonly repository: T[], private readonly selector: (value: T) => boolean,
    private readonly adder: (proxy: SelectionProxy<T>, value: T) => void = (proxy, value) => { proxy.repository.push(value); }) {}
  get selection(): readonly T[] { return this.repository.filter(this.selector); }
  [Symbol.iterator](): Iterator<T> { return this.selection[Symbol.iterator](); }
  get length(): number { return this.selection.length; }
  has(value: T): boolean { return this.selection.includes(value); }
  contains(value: T): boolean { return this.has(value); }
  append(value: T): void { this.adder(this, value); }
  merge(value: T): void { this.append(value); }
  add(value: T): void { this.append(value); }
  delete(predicate: (value: T) => boolean): number {
    if (typeof predicate !== 'function') throw new TypeError('predicate must be callable');
    let removed = 0;
    for (let index = this.repository.length - 1; index >= 0; index--) {
      if (this.selector(this.repository[index]) && predicate(this.repository[index])) { this.repository.splice(index, 1); removed++; }
    }
    return removed;
  }
  clear(): number { return this.delete(() => true); }
  toString(): string { return `SelectionProxy(${JSON.stringify(this.selection)})`; }
}

export type Mapping<K, V> = ReadonlyMap<K, V>;
export type Collection<T> = readonly T[];
