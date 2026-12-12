export const maximumJpegLength = 1_000_000;

// Detailed windows can exceed the relay limit. Reducing quality keeps them visible
// instead of ending the session.
export function boundedJpeg(encode: (quality: number) => Uint8Array, limit = maximumJpegLength) {
  for (const quality of [70, 50, 35, 20]) {
    const jpeg = Buffer.from(encode(quality)).toString('base64');
    if (jpeg.length <= limit) return jpeg;
  }
  throw new Error('Window frame exceeds the supported image size');
}
