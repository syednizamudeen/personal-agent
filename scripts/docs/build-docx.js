#!/usr/bin/env node
// Builds the Word documents in docs/ from their Markdown sources:
//   docs/PRD.md          -> docs/PRD.docx
//   docs/USER_MANUAL.md  -> docs/USER_MANUAL.docx
// The .md files are the source of truth: edit them, then run `npm run docs`, and
// commit both. Never edit the .docx files by hand — the next build overwrites them.
//
// Supports only the Markdown these documents use: # to #### headings, paragraphs,
// "-" bullets (nested by 2 spaces), "1." numbered lists, pipe tables, "> " notes,
// ``` code blocks, and **bold**, *italic*, `code`, [text](url) inline.
const fs = require('fs');
const path = require('path');
const {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, Footer, Header, HeadingLevel,
  LevelFormat, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow,
  TextRun, WidthType,
} = require('docx');

const FONT = 'Arial';
const ACCENT = '1F4E79';
const CONTENT_WIDTH = 9026; // A4 (11906) minus two 1440 margins, in DXA

function inlineRuns(text, base = { font: FONT }) {
  // Every run names its font: some viewers ignore the document default.
  if (!base.font) base = { ...base, font: FONT };
  const runs = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > last) runs.push(new TextRun({ text: text.slice(last, m.index), ...base }));
    const tok = m[0];
    if (tok.startsWith('**')) runs.push(...inlineRuns(tok.slice(2, -2), { ...base, bold: true }));
    else if (tok.startsWith('`')) runs.push(new TextRun({ text: tok.slice(1, -1), ...base, font: 'Consolas', shading: { type: ShadingType.CLEAR, fill: 'EEF2F6' } }));
    else if (tok.startsWith('[')) {
      const [, label, url] = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (/^https?:/.test(url)) runs.push(new ExternalHyperlink({ link: url, children: [new TextRun({ text: label, ...base, style: 'Hyperlink' })] }));
      else runs.push(new TextRun({ text: label, ...base }));
    } else runs.push(...inlineRuns(tok.slice(1, -1), { ...base, italics: true }));
    last = m.index + tok.length;
  }
  if (last < text.length) runs.push(new TextRun({ text: text.slice(last), ...base }));
  return runs;
}

const border = { style: BorderStyle.SINGLE, size: 4, color: 'BFC8D2' };
const cellBorders = { top: border, bottom: border, left: border, right: border };

function table(rows) {
  const cols = rows[0].length;
  // Size columns by their longest cell, within sensible bounds.
  const weights = rows[0].map((_, c) => Math.min(60, Math.max(8, ...rows.map((r) => (r[c] || '').length))));
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.floor((w / total) * CONTENT_WIDTH));
  widths[cols - 1] += CONTENT_WIDTH - widths.reduce((a, b) => a + b, 0);
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    rows: rows.map((r, i) => new TableRow({
      tableHeader: i === 0,
      children: widths.map((w, c) => new TableCell({
        width: { size: w, type: WidthType.DXA },
        borders: cellBorders,
        shading: i === 0 ? { type: ShadingType.CLEAR, fill: 'DCE6F0' } : undefined,
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        children: [new Paragraph({ children: inlineRuns(r[c] || '', i === 0 ? { bold: true } : {}) })],
      })),
    })),
  });
}

// A "> " note: shaded and bordered. Blank "> " lines split it into paragraphs, and
// "> - item" lines become real bullets, all with the same note styling.
function note(lines) {
  const blocks = [];
  for (const l of lines) {
    const item = l.match(/^[-*]\s+(.*)$/);
    if (item) blocks.push({ bullet: true, text: item[1] });
    else if (l.trim() === '') blocks.push(null);
    else if (blocks.length && blocks[blocks.length - 1] && !blocks[blocks.length - 1].bullet) blocks[blocks.length - 1].text += ' ' + l.trim();
    else blocks.push({ bullet: false, text: l.trim() });
  }
  const real = blocks.filter(Boolean);
  return real.map((b, k) => new Paragraph({
    children: inlineRuns(b.text),
    numbering: b.bullet ? { reference: 'bullets', level: 0 } : undefined,
    shading: { type: ShadingType.CLEAR, fill: 'EAF2FA' },
    border: { left: { style: BorderStyle.SINGLE, size: 18, color: ACCENT, space: 8 } },
    indent: b.bullet ? { left: 720, hanging: 360, right: 200 } : { left: 200, right: 200 },
    spacing: { before: k === 0 ? 120 : 0, after: k === real.length - 1 ? 160 : 60 },
  }));
}

const splitRow = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function parse(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let title = '';
  let numberedInstance = 0;
  let inNumberedList = false;
  let para = [];
  const flush = () => {
    if (para.length) out.push(new Paragraph({ children: inlineRuns(para.join(' ')) }));
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const numbered = line.match(/^(\s*)\d+\.\s+(.*)$/);
    if (!numbered && line.trim() !== '') inNumberedList = false;

    if (line.trim() === '') { flush(); continue; }
    if (line.startsWith('```')) {
      flush();
      const code = [];
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
      code.forEach((c, k) => out.push(new Paragraph({
        children: [new TextRun({ text: c || ' ', font: 'Consolas', size: 18 })],
        shading: { type: ShadingType.CLEAR, fill: 'F3F5F7' },
        spacing: { before: k === 0 ? 80 : 0, after: k === code.length - 1 ? 160 : 0 },
      })));
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flush();
      const level = h[1].length;
      if (level === 1) { title = h[2]; out.push(new Paragraph({ heading: HeadingLevel.TITLE, children: inlineRuns(h[2]) })); }
      else out.push(new Paragraph({ heading: [null, null, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][level], children: inlineRuns(h[2]) }));
      continue;
    }
    if (line.trim().startsWith('|')) {
      flush();
      const rows = [];
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) {
        if (!/^\s*\|?\s*:?-{3,}/.test(lines[i])) rows.push(splitRow(lines[i]));
      }
      i--;
      out.push(table(rows), new Paragraph({ spacing: { after: 60 }, children: [] }));
      continue;
    }
    if (line.startsWith('>')) {
      flush();
      const quote = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) quote.push(lines[i].replace(/^>\s?/, ''));
      i--;
      out.push(...note(quote));
      continue;
    }
    const bullet = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (bullet || numbered) {
      flush();
      const [, indent, text] = bullet || numbered;
      const level = Math.min(2, Math.floor(indent.length / 2));
      if (numbered && !inNumberedList) { numberedInstance++; inNumberedList = true; }
      // Continuation lines (indented, not a new item) belong to this item.
      let body = text;
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*([-*]|\d+\.)\s/.test(lines[i + 1])) body += ' ' + lines[++i].trim();
      out.push(new Paragraph({
        numbering: numbered ? { reference: 'numbers', level, instance: numberedInstance } : { reference: 'bullets', level },
        children: inlineRuns(body),
      }));
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return { title, children: out };
}

const heading = (size, color, before, after) => ({
  run: { font: FONT, size, bold: true, color },
  paragraph: { spacing: { before, after }, keepNext: true, keepLines: true },
});

function markdownToDocxBuffer(markdown) {
  const { title, children } = parse(markdown);
  const listLevels = (format, texts) => texts.map((text, level) => ({
    level, format, text, alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
  }));
  const doc = new Document({
    title,
    creator: 'personal-agent',
    styles: {
      default: { document: { run: { font: FONT, size: 22 }, paragraph: { spacing: { after: 120, line: 276 } } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', ...heading(44, ACCENT, 0, 200) },
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, ...heading(32, ACCENT, 360, 140), outlineLevel: 0 },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, ...heading(26, '2E2E2E', 260, 100), outlineLevel: 1 },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, ...heading(23, '2E2E2E', 200, 80), outlineLevel: 2 },
      ],
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: listLevels(LevelFormat.BULLET, ['•', '◦', '▪']) },
        { reference: 'numbers', levels: listLevels(LevelFormat.DECIMAL, ['%1.', '%2.', '%3.']) },
      ],
    },
    sections: [{
      properties: { page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: title, size: 16, color: '7F7F7F' })] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 16, color: '7F7F7F' })] })] }) },
      children,
    }],
  });
  return Packer.toBuffer(doc);
}

module.exports = { markdownToDocxBuffer };

if (require.main === module) {
  const docsDir = path.join(__dirname, '..', '..', 'docs');
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ['PRD', 'USER_MANUAL'];
  (async () => {
    for (const name of names) {
      const buffer = await markdownToDocxBuffer(fs.readFileSync(path.join(docsDir, `${name}.md`), 'utf8'));
      fs.writeFileSync(path.join(docsDir, `${name}.docx`), buffer);
      console.log(`docs/${name}.md -> docs/${name}.docx`);
    }
  })().catch((err) => { console.error(err); process.exit(1); });
}
