import { shareImage, shareImageSize } from "./share-image";

export const alt = "TrailBlaze AI: Colorado trail guide";
export const size = shareImageSize;
export const contentType = "image/png";

export default function Image() {
  return shareImage();
}
