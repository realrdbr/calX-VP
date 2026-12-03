export interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  text: string;
  children: XmlNode[];
}

const decodeXml = (value: string): string => value
  .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
  .replace(/&#([0-9]+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export function parseXml(xml: string | Uint8Array): XmlNode {
  const source = typeof xml === 'string' ? xml.replace(/^\uFEFF/, '') : new TextDecoder('utf-8').decode(xml);
  const root: XmlNode = { name: '', attributes: {}, text: '', children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE(?:[^>"']|"[^"]*"|'[^']*')*>|<\/[^>]+>|<[^>]+>|[^<]+/gi;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = token.exec(source))) {
    if (match.index !== consumed) throw new SyntaxError('Malformed XML');
    consumed = token.lastIndex;
    const part = match[0];
    if (part.startsWith('<!--') || part.startsWith('<?') || /^<!DOCTYPE/i.test(part)) continue;
    if (part.startsWith('<![CDATA[')) {
      stack[stack.length - 1].text += part.slice(9, -3);
    } else if (part.startsWith('</')) {
      const name = part.slice(2, -1).trim();
      if (stack.length === 1 || stack[stack.length - 1].name !== name) throw new SyntaxError('Mismatched XML closing tag');
      stack.pop();
    } else if (part.startsWith('<')) {
      const selfClosing = /\/\s*>$/.test(part);
      const inside = part.slice(1, selfClosing ? part.lastIndexOf('/') : -1).trim();
      const name = /^([^\s/>]+)/.exec(inside)?.[1];
      if (!name) throw new SyntaxError('Malformed XML tag');
      const attributes: Record<string, string> = {};
      const attrs = inside.slice(name.length);
      const attrPattern = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let attr: RegExpExecArray | null;
      let attrConsumed = 0;
      while ((attr = attrPattern.exec(attrs))) {
        if (attrs.slice(attrConsumed, attr.index).trim()) throw new SyntaxError('Malformed XML attribute');
        attributes[attr[1]] = decodeXml(attr[3] ?? attr[4] ?? '');
        attrConsumed = attrPattern.lastIndex;
      }
      if (attrs.slice(attrConsumed).trim()) throw new SyntaxError('Malformed XML attribute');
      const node: XmlNode = { name, attributes, text: '', children: [] };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
    } else {
      stack[stack.length - 1].text += decodeXml(part);
    }
  }
  if (consumed !== source.length || stack.length !== 1 || root.children.length !== 1) throw new SyntaxError('Malformed XML document');
  return root.children[0];
}

export function child(node: XmlNode, path: string): XmlNode | undefined {
  let current: XmlNode | undefined = node;
  for (const part of path.split('/')) current = current?.children.find(item => item.name === part);
  return current;
}

export function children(node: XmlNode, path: string): XmlNode[] {
  return (child(node, path)?.children ?? []);
}

export function text(node: XmlNode, path: string): string {
  return child(node, path)?.text ?? '';
}

export function serializeXml(node: XmlNode, indent = '\t', depth = 0): string {
  const attrs = Object.entries(node.attributes).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
  const pad = indent.repeat(depth);
  if (!node.children.length && !node.text) return `${pad}<${node.name}${attrs}/>`;
  if (!node.children.length) return `${pad}<${node.name}${attrs}>${escapeXml(node.text)}</${node.name}>`;
  const content = [...(node.text ? [escapeXml(node.text)] : []), ...node.children.map(childNode => serializeXml(childNode, indent, depth + 1))].join('\n');
  return `${pad}<${node.name}${attrs}>\n${content}\n${pad}</${node.name}>`;
}

export function xmlNode(name: string, value?: unknown, attributes: Record<string, string> = {}, childNodes: Array<XmlNode | undefined> = []): XmlNode {
  return { name, attributes, text: value === undefined || value === null ? '' : String(value), children: childNodes.filter((item): item is XmlNode => item !== undefined) };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
