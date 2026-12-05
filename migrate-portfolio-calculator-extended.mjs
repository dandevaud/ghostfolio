import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const ROOT_DIR = process.cwd();
const PORTFOLIO_DIR = path.join(
  ROOT_DIR,
  'apps/api/src/app/portfolio/calculator'
);
const BASE_CALCULATOR_FILE = path.join(
  PORTFOLIO_DIR,
  'portfolio-calculator.ts'
);
const EXTENDED_CALCULATOR_FILE = path.join(
  PORTFOLIO_DIR,
  'portfolio-calculator-extended.ts'
);
const DIFF_REPORT_FILE = path.join(
  ROOT_DIR,
  'portfolio-calculator-overrides-diff.html'
);
const SCRIPT_FILE = path.join(
  ROOT_DIR,
  'migrate-portfolio-calculator-extended.mjs'
);

const DRY_RUN = process.argv.includes('--dry-run');

const SKIP_DIRECTORIES = new Set([
  '.git',
  '.nx',
  '.yarn',
  'coverage',
  'dist',
  'node_modules',
  'tmp'
]);

const CODE_EXTENSIONS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx'
]);

function isExcludedFile(filePath) {
  const normalizedPath = path.normalize(filePath);

  return (
    normalizedPath === path.normalize(BASE_CALCULATOR_FILE) ||
    normalizedPath === path.normalize(EXTENDED_CALCULATOR_FILE) ||
    normalizedPath === path.normalize(SCRIPT_FILE)
  );
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function lineDiff(baseLines, extendedLines) {
  const rows = baseLines.length + 1;
  const cols = extendedLines.length + 1;
  const lcs = Array.from({ length: rows }, () => {
    return Array(cols).fill(0);
  });

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      if (baseLines[i - 1] === extendedLines[j - 1]) {
        lcs[i][j] = lcs[i - 1][j - 1] + 1;
      } else {
        lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
      }
    }
  }

  const result = [];
  let i = baseLines.length;
  let j = extendedLines.length;

  while (i > 0 && j > 0) {
    if (baseLines[i - 1] === extendedLines[j - 1]) {
      result.push({ type: 'context', value: baseLines[i - 1] });
      i -= 1;
      j -= 1;
    } else if (lcs[i - 1][j] >= lcs[i][j - 1]) {
      result.push({ type: 'remove', value: baseLines[i - 1] });
      i -= 1;
    } else {
      result.push({ type: 'add', value: extendedLines[j - 1] });
      j -= 1;
    }
  }

  while (i > 0) {
    result.push({ type: 'remove', value: baseLines[i - 1] });
    i -= 1;
  }

  while (j > 0) {
    result.push({ type: 'add', value: extendedLines[j - 1] });
    j -= 1;
  }

  return result.reverse();
}

function getMemberName(member) {
  const memberName = member.name;

  if (!memberName) {
    return null;
  }

  if (ts.isIdentifier(memberName) || ts.isStringLiteral(memberName)) {
    return memberName.text;
  }

  return null;
}

function getClassMembersByName(sourceText, className) {
  const sourceFile = ts.createSourceFile(
    `${className}.ts`,
    sourceText,
    ts.ScriptTarget.Latest,
    true
  );

  const classDeclaration = sourceFile.statements.find((statement) => {
    return (
      ts.isClassDeclaration(statement) && statement.name?.text === className
    );
  });

  if (!classDeclaration) {
    throw new Error(`Could not find class '${className}'`);
  }

  const membersByName = new Map();

  for (const member of classDeclaration.members) {
    if (
      !ts.isMethodDeclaration(member) &&
      !ts.isGetAccessorDeclaration(member) &&
      !ts.isSetAccessorDeclaration(member)
    ) {
      continue;
    }

    const name = getMemberName(member);

    if (!name || !member.body) {
      continue;
    }

    const memberText = sourceText.slice(
      member.getStart(sourceFile),
      member.end
    );
    membersByName.set(name, memberText);
  }

  return membersByName;
}

function renderDiffReport({ baseMembers, extendedMembers }) {
  const overriddenMethods = [...extendedMembers.keys()]
    .filter((name) => {
      return baseMembers.has(name);
    })
    .sort((a, b) => {
      return a.localeCompare(b);
    });

  const sections = overriddenMethods.map((methodName) => {
    const baseMethodText = baseMembers.get(methodName);
    const extendedMethodText = extendedMembers.get(methodName);
    const diffRows = lineDiff(
      baseMethodText.split('\n'),
      extendedMethodText.split('\n')
    );

    const lines = diffRows
      .map(({ type, value }) => {
        const prefix = type === 'add' ? '+' : type === 'remove' ? '-' : ' ';
        return `<div class="line ${type}"><span class="prefix">${prefix}</span>${escapeHtml(value)}</div>`;
      })
      .join('\n');

    return `<section class="method">
  <h2>${escapeHtml(methodName)}</h2>
  <div class="code">${lines}</div>
</section>`;
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Portfolio Calculator Override Diff</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; margin: 24px; }
    h1 { margin-bottom: 8px; }
    .summary { color: #555; margin-bottom: 24px; }
    .method { margin-bottom: 32px; }
    .code { border: 1px solid #ddd; border-radius: 6px; overflow: hidden; background: #fafafa; }
    .line { display: grid; grid-template-columns: 24px 1fr; white-space: pre; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; line-height: 1.4; padding: 2px 8px; }
    .line.context { background: #fff; }
    .line.add { background: #e6ffec; }
    .line.remove { background: #ffeef0; }
    .prefix { color: #666; user-select: none; }
  </style>
</head>
<body>
  <h1>PortfolioCalculator vs PortfolioCalculatorExtended</h1>
  <p class="summary">Overridden methods: ${overriddenMethods.length}</p>
  ${sections.join('\n')}
</body>
</html>`;
}

function replaceIdentifierReferences(sourceText) {
  const sourceFile = ts.createSourceFile(
    'file.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true
  );

  const ranges = [];

  function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'PortfolioCalculator') {
      ranges.push([node.getStart(sourceFile), node.getEnd()]);
    }

    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);

  if (ranges.length === 0) {
    return sourceText;
  }

  let updated = sourceText;

  for (let index = ranges.length - 1; index >= 0; index -= 1) {
    const [start, end] = ranges[index];
    updated =
      updated.slice(0, start) +
      'PortfolioCalculatorExtended' +
      updated.slice(end);
  }

  return updated;
}

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const filePaths = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      if (!['.github', '.vscode'].includes(entry.name)) {
        continue;
      }
    }

    if (SKIP_DIRECTORIES.has(entry.name)) {
      continue;
    }

    const absolutePath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      const nested = await collectFiles(absolutePath);
      filePaths.push(...nested);
      continue;
    }

    if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name))) {
      filePaths.push(absolutePath);
    }
  }

  return filePaths;
}

async function updatePrivateToProtected() {
  const source = await readFile(BASE_CALCULATOR_FILE, 'utf8');
  const updated = source.replaceAll(/(^\s*)private(\s+)/gm, '$1protected$2');

  if (source !== updated && !DRY_RUN) {
    await writeFile(BASE_CALCULATOR_FILE, updated);
  }

  return source !== updated;
}

async function updateReferences() {
  const files = await collectFiles(ROOT_DIR);
  let changedFileCount = 0;

  for (const filePath of files) {
    if (isExcludedFile(filePath)) {
      continue;
    }

    const originalContent = await readFile(filePath, 'utf8');

    let updatedContent = originalContent
      .replaceAll(
        /(portfolio\/calculator\/portfolio-calculator)(?!-extended)(?=['"])/g,
        '$1-extended'
      )
      .replaceAll(
        /(\.\/portfolio-calculator)(?!-extended)(?=['"])/g,
        '$1-extended'
      );

    updatedContent = replaceIdentifierReferences(updatedContent);

    if (updatedContent !== originalContent) {
      changedFileCount += 1;

      if (!DRY_RUN) {
        await writeFile(filePath, updatedContent);
      }
    }
  }

  return changedFileCount;
}

async function writeDiffReport() {
  const baseSource = await readFile(BASE_CALCULATOR_FILE, 'utf8');
  const extendedSource = await readFile(EXTENDED_CALCULATOR_FILE, 'utf8');

  const baseMembers = getClassMembersByName(baseSource, 'PortfolioCalculator');
  const extendedMembers = getClassMembersByName(
    extendedSource,
    'PortfolioCalculatorExtended'
  );

  const html = renderDiffReport({ baseMembers, extendedMembers });

  await writeFile(DIFF_REPORT_FILE, html);

  return [...extendedMembers.keys()].filter((name) => {
    return baseMembers.has(name);
  }).length;
}

async function ensureBaseFilesExist() {
  await stat(BASE_CALCULATOR_FILE);
  await stat(EXTENDED_CALCULATOR_FILE);
}

async function main() {
  await ensureBaseFilesExist();

  const privateUpdated = await updatePrivateToProtected();
  const referenceChanges = await updateReferences();
  const overrideCount = await writeDiffReport();

  console.log(
    JSON.stringify(
      {
        dryRun: DRY_RUN,
        privateUpdated,
        referenceChanges,
        diffReportFile: path.relative(ROOT_DIR, DIFF_REPORT_FILE),
        overrideCount
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
