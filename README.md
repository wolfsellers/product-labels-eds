# Product Labels storefront kit

Paints the labels of the Product Labels app on top of each product image in an
**Edge Delivery Services** storefront built on the
[Adobe Commerce boilerplate](https://github.com/hlxsites/aem-boilerplate-commerce) and its drop-ins.
There is no build step: two files that you copy to your storefront repository.

| File                        | Goes in your storefront as  |
| --------------------------- | --------------------------- |
| `scripts/product-labels.js` | `scripts/product-labels.js` |
| `styles/product-labels.css` | `styles/product-labels.css` |

The script loads its own stylesheet (with `loadCSS` and `window.hlx.codeBasePath`).

## Requirements

- A storefront on the Commerce boilerplate. The script imports `scripts/aem.js`,
  `scripts/commerce.js` (`CS_FETCH_GRAPHQL`), `@dropins/tools/event-bus.js` and
  `@dropins/tools/lib/aem/configs.js`, which the boilerplate already has.
- Catalog Service configured in the storefront (the `cs` headers of `config.json`).
- For labels limited to customer groups, the authentication drop-in (it emits `auth/group-uid`).
  Without it, every shopper counts as a guest.

## Setup

1. **Install the app** in your Commerce instance from its Adobe Exchange listing (see the
   [merchant guide](docs/merchant-guide.md#installation)).

2. **Allow your storefront origins.** On the app's configuration page in Adobe Exchange, add them
   to **Storefront origins**, separated by commas:

   ```text
   https://www.example.com,https://*--my-repo--my-org.aem.page,https://*--my-repo--my-org.aem.live
   ```

3. **Configure the storefront.** Copy the URL from **Catalog > Product Labels > Settings >
   Connect your storefront** in the Commerce Admin. In `config.json` (or the site configuration
   sheet), inside `public.default`, add it as `product-labels-endpoint`:

   ```json
   "product-labels-endpoint": "https://<namespace>.adobeioruntime.net/api/v1/web/ProductLabels/storefront-labels"
   ```

   Without this key, or with a URL that is not `https`, the script requests and paints nothing.

4. **Copy the two files** to `scripts/` and `styles/` in your storefront.

5. **Call `decorateLabels`** wherever a product image is rendered (examples below).

## Usage

```js
import('../../scripts/product-labels.js')
  .then(({ decorateLabels }) => decorateLabels(host, product, mode, { frame }))
  .catch(() => {});
```

| Parameter | What it is                                                                                  |
| --------- | ------------------------------------------------------------------------------------------- |
| `host`    | The image container. It gets `position: relative` and the labels layer on top.              |
| `product` | The product as the drop-in or Catalog Service returns it (see accepted shapes below).       |
| `mode`    | `'category'` in listings and cards, `'product'` on the product page.                         |
| `frame`   | Optional. Selector of an element inside `host` that the layer fits to (a gallery's image).  |

- Safe to call without awaiting: it never throws. If the service fails, nothing is painted.
- It replaces any labels already in `host`, so call it every time the drop-in re-renders the
  image.
- One request to the service per page, cached for 5 minutes in `sessionStorage`. Missing
  categories and variants are requested from Catalog Service in one query per page, only when a
  label needs them.

### Accepted product shapes

- Catalog Service `ProductView` (`price` or `priceRange`, `attributes`, `inStock`).
- The product search drop-in's product (PLP): `price` / `priceRange`.
- The product details drop-in's model (PDP): `prices`, `attributes`, `inStock`, `productType`.

`sku` is always required.

### Product listing page (`blocks/product-list-page`)

In the `ProductImage` slot of `SearchResults`, on the link that wraps the image:

```js
ProductImage: (ctx) => {
  const { product, defaultImageProps } = ctx;
  const anchorWrapper = document.createElement('a');
  anchorWrapper.href = getProductLink(product.urlKey, product.sku);
  tryRenderAemAssetsImage(ctx, { alias: product.sku, imageProps: defaultImageProps, wrapper: anchorWrapper });
  import('../../scripts/product-labels.js')
    .then(({ decorateLabels }) => decorateLabels(anchorWrapper, product, 'category'))
    .catch(() => {});
},
```

### Product page (`blocks/product-details`)

When the product data arrives (`pdp/data`), on the gallery. `frame` fits the layer to the main
image, without the thumbnails column:

```js
events.on('pdp/data', (product) => {
  if (!product?.sku) return;
  import('../../scripts/product-labels.js')
    .then(({ decorateLabels }) => [$gallery, $galleryMobile]
      .forEach((gallery) => decorateLabels(gallery, product, 'product', {
        frame: '.pdp-carousel__wrapper',
      })))
    .catch(() => {});
}, { eager: true });
```

### Recommendations and other cards

Same as the listing, with the image container as `host`. If that container is an inline link,
give it a box:

```css
.product-recommendations .product-grid-item a.product-labels-host {
  display: block;
}
```

## What the browser decides

- **Store view**: a label limited to store views is shown only when the Catalog Service header
  `Magento-Store-View-Code` (`getHeaders('cs')`) is one of them.
- **Customer group**: the group comes from the `auth/group-uid` event; when it changes (sign in
  or out) the labels are repainted. This is not access control: the public endpoint returns every
  active label.
- **Conditions, text variables and global settings**: the same rules the app uses in the Admin.
- **Prices**: in the page's language (`<html lang>`) and the product's currency.

## Styles

Adjust these classes from your storefront's CSS:

| Class                                              | Element                              |
| -------------------------------------------------- | ------------------------------------ |
| `.product-labels-host`                             | The container (`position: relative`) |
| `.product-labels`                                  | The layer on top of the image        |
| `.product-labels__slot[data-position=…]`           | One of the 9 positions               |
| `.product-label`, `--text`, `--shape`, `--image`   | A label                              |
| `.product-label__text`                             | Its text                             |
| `.product-label__tooltip`                          | Its tooltip                          |

## Security

- Everything from the service is data: text goes in through `textContent`, and advanced CSS is
  applied one declaration at a time, dropping `url()`, `expression()`, `@` and `javascript:`.
- Links can only be site paths or `http(s)`; images, only `https`.
- The endpoint is accepted only over `https` (or `http` on `localhost` for development).

## Updating

Copy both files again when a new version of the kit is released. Each release is tagged with the
version of the Product Labels app it matches (for example `v1.0.0`).

## License

[MIT](LICENSE). The Product Labels app itself is distributed through Adobe Exchange under its
[End User License Agreement](docs/eula.md) (USD 99 per production domain); this kit does not work
without a licensed copy of the app.
