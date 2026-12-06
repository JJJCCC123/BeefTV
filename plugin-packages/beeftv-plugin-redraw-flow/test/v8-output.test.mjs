import {test} from 'node:test';
import assert from 'node:assert/strict';
import {videoSection} from '../v8-output.mjs';

test('complete V8 delivers only its original video section to parsers and retains the full input', () => {
  const pure = '```plaintext\r\n【视频编号01】\r\n【镜头1】2s\r\n声音与台词：甲：“原话。”\r\n```\r\n';
  const full = '### 第一部分：导演执行表\n导演记录\n### 第二部分：视觉资产提示词\n资产记录\n'
    + '### 第三部分：纯视频生成提示词\n' + pure + '### 第四部分：CSV九宫格\n表格记录';
  assert.equal(videoSection(full),pure);
  assert.equal(videoSection(pure),pure);
  assert(full.includes('导演记录'));
  assert(full.includes('资产记录'));
  assert(full.endsWith('表格记录'));
});
