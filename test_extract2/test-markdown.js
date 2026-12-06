const fs = require('fs');
const DOMPurify = require('dompurify');
const { JSDOM } = require('jsdom');
const window = new JSDOM('').window;
const purify = DOMPurify(window);
const marked = require('marked');

const testMd = `# Hello World

**Bold** and *italic* text.

\`\`\`javascript
console.log('Hello');
\`\`\`

- List item 1
- List item 2

[Link](https://example.com)

<script>alert('xss')</script>
`;

marked.setOptions({ breaks: true, gfm: true });
const html = marked.parse(testMd);
const clean = purify.sanitize(html, {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'u', 'del', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'a', 'img', 'hr', 'div', 'span'],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'style', 'src', 'alt', 'title', 'class', 'id'],
  KEEP_CONTENT: true
});

console.log('Input:', testMd);
console.log('Output:', clean);
console.log('Has script tag:', clean.includes('script'));