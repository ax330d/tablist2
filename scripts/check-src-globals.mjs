/**
 * Fails when Node globals type-check under the root tsconfig.json, the one that checks `src/`: the shipped code runs in
 * a browser, where `process`, `Buffer` and `require` do not exist, and a Node type package pulled in by a test folder
 * (the benchmark's `types: ["node"]`, a `/// <reference types="node" />` in a unit test) must not leak into it. The
 * check builds the real root program: the files the root tsconfig.json names, its project references, and one more file
 * that exists only in memory and uses those names; it expects a "Cannot find name" error in that file for each name. A
 * Node type that any included file brings in makes a name known, and the check fails.
 * It also fails when `tests/bench`, which has its own tsconfig with Node types, is among the files of the root one.
 * Uses the TypeScript compiler API. https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API
 */
import { resolve } from 'node:path';
import ts from 'typescript';

const NODE_NAMES = ['process', 'Buffer', 'require', '__dirname'];
const canaryPath = resolve('src/js/__node-globals-canary.ts');
const canaryText = NODE_NAMES.map(
  (name, i) => `export const use${i} = typeof ${name} === 'undefined' ? 0 : ${name};`,
).join('\n');

const configPath = ts.findConfigFile('.', ts.sys.fileExists, 'tsconfig.json');
if (!configPath) throw new Error('check-src-globals: no tsconfig.json');
const read = ts.readConfigFile(configPath, ts.sys.readFile);
if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, '.');
const errors = [];

const benchFiles = config.fileNames.map((f) => resolve(f)).filter((f) => f.includes('/tests/bench/'));
if (benchFiles.length > 0) {
  errors.push(
    `tests/bench is part of the root tsconfig.json (${benchFiles.length} files, e.g. ${benchFiles[0]}): add it to "exclude"`,
  );
}

const host = ts.createCompilerHost(config.options);
const { fileExists, readFile, getSourceFile } = host;
host.fileExists = (file) => resolve(file) === canaryPath || fileExists(file);
host.readFile = (file) => (resolve(file) === canaryPath ? canaryText : readFile(file));
host.getSourceFile = (file, languageVersion, ...rest) =>
  resolve(file) === canaryPath
    ? ts.createSourceFile(file, canaryText, languageVersion)
    : getSourceFile(file, languageVersion, ...rest);
const program = ts.createProgram({
  rootNames: [...config.fileNames, canaryPath],
  options: config.options,
  projectReferences: config.projectReferences,
  host,
});
const diagnostics = program.getSemanticDiagnostics(program.getSourceFile(canaryPath));
const messages = diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
for (const name of NODE_NAMES) {
  if (!messages.some((m) => m.startsWith(`Cannot find name '${name}'`))) {
    errors.push(`'${name}' type-checks in src/: a Node type package is loaded by the root tsconfig.json`);
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
