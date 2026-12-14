// macOS sometimes hands over a tiny, blurred picture of a window enlarged to the requested width. Rounding then
// makes it a few pixels taller or shorter, which looks like a resized window and would end sharing. It does not
// happen twice in a row, so a new size counts only when the next picture has it too.
export function steadySize<T>(capture: () => Promise<T>, size: (picture: T) => string) {
  let known: string | undefined;
  return async () => {
    let picture = await capture();
    // A window that is being resized never settles, so this must not wait for it.
    for (let attempt = 0; attempt < 3 && size(picture) !== known; attempt++) {
      const next = await capture();
      if (size(next) === size(picture)) known = size(next);
      picture = next;
    }
    known = size(picture);
    return picture;
  };
}
