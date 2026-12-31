import { formatSize } from "../chat/attachments";
import Icon from "./Icon";

// The server sends documents as downloads, so they never open in the page.
export default function DocumentMessage({ file, onOpen }) {
  return (
    <button type="button" className="document" onClick={onOpen} disabled={!file.url} title={`Download ${file.name}`}>
      <Icon name="file" size={22} />
      <span className="document-name">{file.name}</span>
      <small>{formatSize(file.size)}</small>
    </button>
  );
}
