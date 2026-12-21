import { t } from '../i18n.js';
import { ReactNode, useState } from 'react';
import { Icon } from './Icons.js';

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"']+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code className="inline-code" key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        nodes.push(
          <a key={key++} href={linkMatch[2]} target="_blank" rel="noreferrer" className="md-link">
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      nodes.push(
        <a key={key++} href={token} target="_blank" rel="noreferrer" className="md-link">
          {token}
        </a>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable on non-HTTPS LAN origins.
    }
  };
  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{language || t('Code')}</span>
        <button type="button" className="ghost-xs" onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} size={13} />
          <span>{copied ? t('Copied') : t('Copy')}</span>
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

export function extractHeadings(body: string): Array<{ id: string; level: number; text: string }> {
  const headings: Array<{ id: string; level: number; text: string }> = [];
  const lines = body.split('\n');
  let inFence = false;
  lines.forEach((line, index) => {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (match) {
      headings.push({
        id: `reader-heading-${index}`,
        level: match[1].length,
        text: match[2].trim()
      });
    }
  });
  return headings;
}

export function MarkdownView({
  body,
  format = 'plain',
  fontSize = 16,
  lineHeight = 1.78,
  serif = true
}: {
  body: string;
  format?: string;
  fontSize?: number;
  lineHeight?: number;
  serif?: boolean;
}) {
  if (!body.trim()) {
    return (
      <div className="detail-empty-body">
        {t('This note is empty. Select Edit to add text.')}
      </div>
    );
  }

  if (format === 'code') {
    return <CodeBlock language="code" code={body} />;
  }

  const lines = body.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      const start = i;
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(<CodeBlock key={`code-${start}`} language={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const id = `reader-heading-${i}`;
      const text = renderInline(headingMatch[2]);
      if (level === 1) blocks.push(<h2 id={id} key={id} className="md-h1">{text}</h2>);
      else if (level === 2) blocks.push(<h3 id={id} key={id} className="md-h2">{text}</h3>);
      else blocks.push(<h4 id={id} key={id} className="md-h3">{text}</h4>);
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('> ')) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote key={`quote-${start}`} className="md-quote">
          {quoteLines.map((qLine, idx) => <p key={idx}>{renderInline(qLine)}</p>)}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${start}`} className="md-list">
          {items.map((itemText, idx) => <li key={idx}>{renderInline(itemText)}</li>)}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${start}`} className="md-list">
          {items.map((itemText, idx) => <li key={idx}>{renderInline(itemText)}</li>)}
        </ol>
      );
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} className="md-hr" />);
      i += 1;
      continue;
    }

    // Empty line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    const start = i;
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('> ') &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${start}`} className="md-paragraph">
        {paraLines.map((pLine, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            {renderInline(pLine)}
          </span>
        ))}
      </p>
    );
  }

  return (
    <article
      className={`md-content ${serif ? 'is-serif' : 'is-sans'}`}
      style={{ fontSize: `${fontSize}px`, lineHeight }}
    >
      {blocks}
    </article>
  );
}
