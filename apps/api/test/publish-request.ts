import type { PublishImage, PublishRequest } from '../src/publishing/provider.js';

/** An image as tests write it: the ID is made up when it is left out. */
export type TestImage = Omit<PublishImage, 'id'> & { readonly id?: string };

/** What a test may override. `image` stands for a list of one (or none, when null). */
export type RequestOverrides = Omit<Partial<PublishRequest>, 'image' | 'images'> & {
  readonly image?: TestImage | null;
  readonly images?: readonly TestImage[];
};

export function withIds(images: readonly TestImage[]): PublishImage[] {
  return images.map((image, index) => ({ ...image, id: image.id ?? `asset-${index + 1}` }));
}

/** Splits the overrides into the request's own fields, with `image` and `images` made to agree. */
export function imagesOf(overrides: RequestOverrides, fallback: TestImage | null) {
  const { image, images, ...rest } = overrides;
  const list =
    images ??
    (image === undefined ? (fallback === null ? [] : [fallback]) : image === null ? [] : [image]);
  const withId = withIds(list);
  return { ...rest, video: rest.video ?? null, image: withId[0] ?? null, images: withId };
}
