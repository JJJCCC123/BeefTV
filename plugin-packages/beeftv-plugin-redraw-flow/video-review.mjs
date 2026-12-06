// Reviews describe one delivered task; they never change its backend outcome.
export function videoReviewProblem(node) {
  const metadata = node.metadata || {};
  const taskId = metadata.taskId || metadata.appH3Receipt?.taskId;
  const review = metadata.redrawVideoReview;
  if (!taskId || review?.taskId !== taskId || review.status !== 'failed') return '';
  return review.issues?.filter(issue => typeof issue === 'string' && issue.trim()).join('；') || '视频内容复核未通过';
}
