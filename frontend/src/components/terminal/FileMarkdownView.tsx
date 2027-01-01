import MarkdownContent from '../MarkdownContent';
import './FileMarkdownView.css';

/**
 * A Markdown file as it reads, which is as a reply in the chat reads (size,
 * leading, headings, tables: the message rules in index.css): shared by
 * FilePane, the Files pane and a saved page's ResourceBody, so a file reads
 * the same in all of them.
 */
export default function FileMarkdownView({ text }: { text: string }) {
  return (
    <div className="file-markdown terminal-message terminal-message-assistant">
      <MarkdownContent text={text} />
    </div>
  );
}
