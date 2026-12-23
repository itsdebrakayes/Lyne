import { downloadFile } from './apiClient';
import { revokeSoon } from './timing';

/** Downloads a file the server makes and hands it to the person. Returns the name it was saved as. */
export async function saveDownload(path: string, fallbackName: string, body?: unknown): Promise<string> {
  const { blob, filename } = await downloadFile('POST', path, body);
  const name = filename || fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  revokeSoon(url);
  return name;
}
