/* Render model prose and retrieved passages using the same offline Markdown rules. */
const answerMarkdown = window.markdownit({ html: false, breaks: true });
answerMarkdown.disable('image');
answerMarkdown.renderer.rules.text = (tokens, i, opts, env) => {
  const value = tokens[i].content;
  return env.annotate && !env.insideLink ? env.annotate(value) : esc(value);
};
for (const kind of ['link_open', 'link_close']) {
  answerMarkdown.renderer.rules[kind] = (tokens, i, opts, env, renderer) => {
    env.insideLink = kind === 'link_open';
    if (env.insideLink) {
      tokens[i].attrSet('target', '_blank');
      tokens[i].attrSet('rel', 'noopener noreferrer');
    }
    return renderer.renderToken(tokens, i, opts);
  };
}
answerMarkdown.renderer.rules.table_open = () => '<div class="answer-table"><table>';
answerMarkdown.renderer.rules.table_close = () => '</table></div>';
function answerProse(value, annotate, citation = '') {
  const html = answerMarkdown.render(String(value ?? ''), {annotate}).trimEnd();
  const content = citation && html.endsWith('</p>')
    ? html.slice(0, -4) + ' ' + citation + '</p>'
    : html + (citation ? ' ' + citation : '');
  return '<div class="answer-prose">' + content + '</div>';
}
