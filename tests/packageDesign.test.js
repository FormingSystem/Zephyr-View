'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {packageDesign} = require('../extension/packageDesign');

test('prepublish ships the same workbench assets as the development webview', t => {
  const cache = path.join(__dirname, '..', '.cache');
  fs.mkdirSync(cache, {recursive:true});
  const output = fs.mkdtempSync(path.join(cache, 'package-design-'));
  t.after(() => fs.rmSync(output, {recursive:true, force:true}));
  packageDesign(output);
  const media = path.join(__dirname, '..', 'extension', 'media');
  const files = dir => fs.readdirSync(dir, {recursive:true}).filter(name => fs.statSync(path.join(dir, name)).isFile()).sort();
  assert.deepEqual(files(path.join(output,'design')), files(path.join(media,'design')));
  const content = file => file.endsWith('.png') ? fs.readFileSync(file).toString('base64') :
    fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const different = files(output).filter(name => content(path.join(output, name)) !== content(path.join(media, name)));
  assert.deepEqual(different, [], 'prepublish would replace tested files with different versions');
});
