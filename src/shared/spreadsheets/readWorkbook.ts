import * as XLSX from 'xlsx';

/**
 * Excel normally writes Vietnamese CSV as UTF-8 with BOM. Older Excel versions
 * may use Windows-1258 instead. Decode CSV explicitly before handing it to
 * SheetJS; XLSX files keep their original binary decoding.
 */
function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1258').decode(bytes).replace(/^\uFEFF/, '');
  }
}

function delimiterOf(text: string): ',' | ';' {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
}

export function readWorkbookForImport(buffer: Uint8Array, fileName = ''): XLSX.WorkBook {
  if (buffer.byteLength > 10_000_000) throw new Error('File import tối đa 10 MB.');
  const validate = (book: XLSX.WorkBook) => {
    if (!book.SheetNames.length || book.SheetNames.length > 50) throw new Error('File cần từ 1 đến 50 sheet.');
    for (const sheet of Object.values(book.Sheets)) {
      const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
      if (range.e.r >= 20_000 || range.e.c >= 200 || sheet['!fullref']) throw new Error('Sheet import tối đa 20.000 dòng và 200 cột.');
    }
    return book;
  };
  if (!/\.csv$/i.test(fileName)) return validate(XLSX.read(buffer, { type: 'array', raw: true, sheetRows: 20_001 }));
  const text = decodeCsv(buffer);
  return validate(XLSX.read(text, { type: 'string', raw: true, codepage: 65001, FS: delimiterOf(text), sheetRows: 20_001 }));
}
