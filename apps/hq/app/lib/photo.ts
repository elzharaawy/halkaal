const LONGEST = 2000;

/**
 * A photo at most 2000 pixels long, as JPEG: a receipt stays readable at a tenth of the size, and what the phone wrote
 * into the file (where it was taken) stays behind. The photo itself when it is smaller already or cannot be read.
 */
export async function shrinkPhoto(file: File): Promise<File> {
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    return blob && blob.size < file.size
      ? new File([blob], 'receipt.jpg', { type: 'image/jpeg' })
      : file;
  } catch {
    return file;
  }
}
