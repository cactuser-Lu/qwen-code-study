import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];
const disallowedElements = ["img"];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="markdown-body"><ReactMarkdown skipHtml disallowedElements={disallowedElements}
    remarkPlugins={plugins}
    components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>
    {text}
  </ReactMarkdown></div>;
});
