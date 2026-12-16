import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function requestJson(url, { method = 'GET', body } = {}) {
  const args = [
    '--silent',
    '--show-error',
    '--location',
    '--header', 'Accept: application/json',
    '--request', method,
  ];
  if (body !== undefined) {
    args.push('--header', 'Content-Type: application/json', '--data-binary', body);
  }
  args.push('--write-out', '\n%{http_code}', url);

  let stdout;
  try {
    ({ stdout } = await execFileAsync('curl', args, { maxBuffer: 20 * 1024 * 1024 }));
  } catch (error) {
    throw new Error(`curl non riuscito: ${error.stderr?.trim() || error.message}`);
  }

  const separator = stdout.lastIndexOf('\n');
  const status = Number(stdout.slice(separator + 1).trim());
  const text = stdout.slice(0, separator);
  let response;
  try {
    response = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Risposta non JSON da ${url}: ${text.slice(0, 200)}`);
  }
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}: ${JSON.stringify(response)}`);
  return response;
}
