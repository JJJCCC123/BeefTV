import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseResponse} from '../scripts/result.mjs';
const batch={shots:[{index:1,start:0,end:5}],clipStart:0,clipEnd:5};
const response=()=>({audio_access:'原声音轨可访问',shots:[{index:1,start:0,end:5,action_and_expression:'人物转身，随后只有配乐',utterance_ids:['u1','u2']}],utterances:[{id:'u1',start:0,end:1,speaker:'人物',type:'对白',text:'不要改这句话。'},{id:'u2',start:1,end:5,speaker:'无',type:'无',text:''}],uncertainties:[]});
test('silent sound annotations do not reject a real recognition response or become dialogue',()=>{
  const parsed=parseResponse(JSON.stringify(response()),batch).data;
  assert.deepEqual(parsed.utterances.map(u=>u.text),['不要改这句话。']);
  assert.deepEqual(parsed.shots[0].utterance_ids,['u1']);
  assert.equal(parsed.uncertainties.length,1);
});
test('missing actual dialogue remains invalid',()=>{
  const value=response();value.utterances[1].type='对白';
  assert.throws(()=>parseResponse(JSON.stringify(value),batch),/对白时码或正文无效/);
});
test('nonempty lyrics are preserved exactly',()=>{
  const value=response();value.utterances[1].type='歌词';value.utterances[1].text='唱出的原词';
  const parsed=parseResponse(JSON.stringify(value),batch).data;
  assert.equal(parsed.utterances[1].text,'唱出的原词');
  assert.deepEqual(parsed.shots[0].utterance_ids,['u1','u2']);
});
test('silence annotations never bypass unavailable original audio',()=>{
  const value=response();value.audio_access='unavailable';
  assert.throws(()=>parseResponse(JSON.stringify(value),batch),/原声音轨/);
});
