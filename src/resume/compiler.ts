import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type DetectedCompiler = 'tectonic' | 'pdflatex' | 'xelatex' | null;

async function isCommandAvailable(cmd: string): Promise<boolean> {
  try {
    await execFileAsync(cmd, ['--version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export async function detectLatexCompiler(preference = 'auto'): Promise<DetectedCompiler> {
  const pref = preference.toLowerCase().trim();
  if (pref === 'none') return null;
  if (pref === 'tectonic' || pref === 'pdflatex' || pref === 'xelatex') {
    return (await isCommandAvailable(pref)) ? pref : null;
  }

  for (const candidate of ['tectonic', 'pdflatex', 'xelatex'] as const) {
    if (await isCommandAvailable(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function compileLatexToPdf(
  texPath: string,
  preference = 'auto'
): Promise<{ pdfPath: string | null; compiler: DetectedCompiler; error?: string }> {
  const compiler = await detectLatexCompiler(preference);
  if (!compiler) {
    return {
      pdfPath: null,
      compiler: null,
      error:
        'No LaTeX compiler found on PATH (checked tectonic, pdflatex, xelatex). Install Tectonic or MiKTeX to compile PDFs automatically.',
    };
  }

  const outDir = path.dirname(texPath);
  const baseName = path.basename(texPath, path.extname(texPath));
  const pdfPath = path.join(outDir, `${baseName}.pdf`);

  try {
    if (compiler === 'tectonic') {
      await execFileAsync('tectonic', ['--outdir', outDir, texPath], {
        cwd: outDir,
        timeout: 120_000,
      });
    } else {
      await execFileAsync(
        compiler,
        ['-interaction=nonstopmode', '-halt-on-error', '-output-directory', outDir, texPath],
        { cwd: outDir, timeout: 120_000 }
      );
    }

    if (!fs.existsSync(pdfPath)) {
      return { pdfPath: null, compiler, error: `${compiler} exited without creating ${pdfPath}` };
    }
    return { pdfPath, compiler };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { pdfPath: null, compiler, error: `${compiler} failed: ${msg}` };
  }
}
