const { unzipSync, strFromU8 } = require('fflate');
const { markdownToDocxBuffer } = require('../../scripts/docs/build-docx');

async function documentXml(markdown) {
  const buffer = await markdownToDocxBuffer(markdown);
  return strFromU8(unzipSync(new Uint8Array(buffer))['word/document.xml']);
}

describe('markdownToDocxBuffer', () => {
  it('turns markdown headings, lists, tables and inline formatting into Word structures', async () => {
    const xml = await documentXml(
      [
        '# Manual',
        '',
        '## Getting started',
        '',
        'Open the **portal** and click `Login`.',
        '',
        '- first bullet',
        '- second bullet',
        '',
        '1. step one',
        '2. step two',
        '',
        '| Field | Meaning |',
        '|---|---|',
        '| Status | Whether it is on |',
        '',
        '> **Tip:** keep the phone charged.',
      ].join('\n'),
    );

    expect(xml).toContain('w:val="Title"');
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toMatch(/<w:b\/>.*?portal/s);
    expect(xml).toContain('Login');
    expect((xml.match(/<w:numPr>/g) || []).length).toBe(4);
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('Whether it is on');
    expect(xml).toContain('keep the phone charged.');
    // Markdown syntax must not leak into the document text.
    expect(xml).not.toMatch(/\*\*|\| ---|^- /m);
  });

  it('keeps a bullet list inside a note as separate bullet paragraphs', async () => {
    const xml = await documentXml('> Intro line:\n>\n> - first\n> - second\n>\n> Closing line.\n');
    expect((xml.match(/<w:numPr>/g) || []).length).toBe(2);
    expect(xml).not.toContain('- first');
    expect(xml).toContain('Closing line.');
  });

  it('restarts numbering for each separate numbered list', async () => {
    const xml = await documentXml('1. a\n2. b\n\ntext\n\n1. c\n');
    const numIds = [...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1]);
    expect(numIds).toHaveLength(3);
    expect(numIds[0]).toBe(numIds[1]);
    expect(numIds[2]).not.toBe(numIds[0]);
  });
});
