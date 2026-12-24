/** A file's bytes or text through `FileReader`, which every browser (and jsdom) offers. */
function readAs<T extends ArrayBuffer | string>(file: Blob, as: "bytes" | "text"): Promise<T> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as T);
    reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
    if (as === "bytes") reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  });
}

/** A text file's content (UTF-8). */
export function readText(file: Blob): Promise<string> {
  return readAs<string>(file, "text");
}

/** A file's bytes. */
export function readBytes(file: Blob): Promise<ArrayBuffer> {
  return readAs<ArrayBuffer>(file, "bytes");
}
