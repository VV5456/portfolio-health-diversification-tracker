import React from 'react';

/**
 * Renders the assistant's plain-text reply with the little formatting models tend to use:
 * paragraphs, "- " / "* " / "1. " lists and **bold**. Built from React elements only
 * (no dangerouslySetInnerHTML), so model output can never inject HTML or scripts.
 */
const renderInline = (text: string, keyPrefix: string): React.ReactNode[] =>
  text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={`${keyPrefix}-${i}`} className="font-semibold text-white">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={`${keyPrefix}-${i}`}>{part}</React.Fragment>
    )
  );

export const ChatText: React.FC<{ text: string }> = ({ text }) => {
  const blocks: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushList = () => {
    if (!list) return;
    const items = list.items.map((item, i) => <li key={i}>{renderInline(item, `li${blocks.length}-${i}`)}</li>);
    blocks.push(
      list.ordered ? (
        <ol key={`b${blocks.length}`} className="list-decimal pl-5 space-y-0.5">{items}</ol>
      ) : (
        <ul key={`b${blocks.length}`} className="list-disc pl-5 space-y-0.5">{items}</ul>
      )
    );
    list = null;
  };

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = !!numbered;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]);
      continue;
    }
    flushList();
    if (line) blocks.push(<p key={`b${blocks.length}`}>{renderInline(line, `p${blocks.length}`)}</p>);
  }
  flushList();

  return <div className="space-y-2">{blocks}</div>;
};
