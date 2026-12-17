import { describe, expect, it } from 'vitest';
import { insertOnOwnLine, pastedFiles, replacePlaceholder, uploadPlaceholder } from './uploads.js';

describe('upload text edits', () => {
  it('escapes the brackets of a file name in the placeholder', () => {
    expect(uploadPlaceholder('shot [1].png')).toBe('[Uploading shot \\[1\\].png…]()');
  });

  it('numbers the placeholder until it is not taken', () => {
    const taken = new Set(['[Uploading image.png…]()', '[Uploading image.png (2)…]()']);
    expect(uploadPlaceholder('image.png', (placeholder) => taken.has(placeholder))).toBe(
      '[Uploading image.png (3)…]()',
    );
  });

  it('inserts on a line of its own, over the selection, and puts the cursor after it', () => {
    expect(insertOnOwnLine('ab', 1, 1, 'X')).toEqual({ text: 'a\nX\nb', cursor: 4 });
    expect(insertOnOwnLine('a\n\nb', 2, 2, 'X')).toEqual({ text: 'a\nX\nb', cursor: 3 });
    expect(insertOnOwnLine('', 0, 0, 'X')).toEqual({ text: 'X\n', cursor: 2 });
    expect(insertOnOwnLine('a old b', 2, 5, 'X')).toEqual({ text: 'a \nX\n b', cursor: 5 });
  });

  it('replaces the placeholder, removes it with its line break, or leaves text it is gone from', () => {
    const placeholder = uploadPlaceholder('a.png');
    expect(replacePlaceholder(`x\n${placeholder}\ny`, placeholder, '![a](/u/a.png)')).toBe(
      'x\n![a](/u/a.png)\ny',
    );
    expect(replacePlaceholder(`x\n${placeholder}\ny`, placeholder, '')).toBe('x\ny');
    expect(replacePlaceholder('edited meanwhile', placeholder, '![a](/u/a.png)')).toBe(
      'edited meanwhile',
    );
  });

  it('takes the files of a paste unless it is copied text with its picture', () => {
    const file = new File(['png'], 'image.png');
    const clipboard = (types: string[]) => ({ types, files: [file] });
    expect(pastedFiles(clipboard(['Files']))).toEqual([file]);
    // "Copy image" in a browser: the image and its HTML, no plain text.
    expect(pastedFiles(clipboard(['text/html', 'Files']))).toEqual([file]);
    expect(pastedFiles(clipboard(['text/plain', 'text/html', 'Files']))).toEqual([]);
    expect(pastedFiles(clipboard(['text/plain', 'text/rtf', 'Files']))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });
});
