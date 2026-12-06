// Select the authored video section for program consumption; keep the full
// director/asset/video document in the node and task result.
export function videoSection(text) {
  const heading = /^[^\r\n]*第三部分[：:、 \t]+纯视频(?:生成)?提示词[^\r\n]*(?:\r?\n|$)/m.exec(text);
  if (!heading) return text;
  const body = text.slice(heading.index + heading[0].length);
  const end = /^[^\r\n]*第四部分[：:、 \t]+CSV[^\r\n]*(?:\r?\n|$)/im.exec(body);
  return body.slice(0, end?.index ?? body.length);
}
