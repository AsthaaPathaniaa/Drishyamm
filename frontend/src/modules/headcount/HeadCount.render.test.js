/**
 * The page renders at all.
 *
 * This is the only test in the module that runs HeadCount itself rather than
 * one of its helpers, and it exists because of a bug no helper test could
 * have caught: `detector` was declared ~150 lines BELOW toggleHeadcount,
 * which names it in its dependency array. A dependency array is an ordinary
 * argument, evaluated during render, so the `const` was still in its
 * temporal dead zone — every render threw "Cannot access 'detector' before
 * initialization" and every operator got the error boundary instead of the
 * wall. The page was dead on arrival while all of counting-status.js stayed
 * green.
 *
 * So the claim here is deliberately shallow and unconditional: rendering the
 * component does not throw. Anything that breaks the render — a hook reading
 * a binding above its declaration, a bad import, a throw in the top-level
 * body — fails this test.
 *
 * How it runs: the repo's test runner is plain `node --test`, with no JSX
 * transform, no bundler resolution for the `@/` alias and no DOM. So the
 * component is bundled on the fly with esbuild (vite's own copy, already in
 * node_modules) and rendered with react-dom/server. Server rendering runs
 * the component body — where the error was — but not effects, so the page's
 * polling never fires and no network is touched. That also means this test
 * says nothing about behaviour after mount; the helpers own that.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '../..');

/**
 * Bundle a server-rendering entry for `HeadCount.jsx` and return its render().
 *
 * The entry wraps the page in the two providers the real tree puts above
 * every page (see main.jsx): a router, because the header links to Zone
 * Setup with react-router's <Link>, and TooltipProvider, because the
 * diagnostics pill is a tooltip. Those wrappers are the only scaffolding:
 * no mocked props, no stubbed services.
 */
async function headCountRenderer() {
  const { build } = await import('esbuild');
  const dir = mkdtempSync(path.join(tmpdir(), 'headcount-render-'));
  // CommonJS output: react-dom/server is CJS and require()s node builtins,
  // which an ESM bundle cannot do.
  const bundle = path.join(dir, 'bundle.cjs');

  // The entry goes in on stdin with resolveDir set to this directory, so bare
  // imports resolve against the app's own node_modules and './' means this
  // folder. A generated file in the temp dir would resolve neither.
  const entry = [
    "import { createElement } from 'react';",
    "import { renderToString } from 'react-dom/server';",
    "import { MemoryRouter } from 'react-router-dom';",
    "import { TooltipProvider } from '@/core/ui/tooltip';",
    "import HeadCount from './HeadCount.jsx';",
    'export const render = () => renderToString(',
    '  createElement(MemoryRouter, null,',
    '    createElement(TooltipProvider, null, createElement(HeadCount))),',
    ');',
  ].join('\n');

  await build({
    stdin: {
      contents: entry, resolveDir: here, sourcefile: 'headcount-entry.jsx', loader: 'jsx',
    },
    outfile: bundle,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    logLevel: 'silent',
    // Vite-only syntax and asset imports the Node bundle has no use for.
    define: { 'import.meta.env': '{}' },
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
    alias: { '@': SRC },
  });

  // The module body reads location.hostname to pick the detector's base URL.
  globalThis.location ??= { hostname: 'localhost', href: 'http://localhost/' };

  const mod = createRequire(import.meta.url)(bundle);
  return {
    render: mod.render,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('the Head Count page renders without throwing', async (t) => {
  const { render, cleanup } = await headCountRenderer();
  t.after(cleanup);

  let html;
  assert.doesNotThrow(() => { html = render(); },
    'rendering HeadCount threw — the page would show the error boundary');
  assert.ok(html.length > 0, 'HeadCount rendered nothing');
});
