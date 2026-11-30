# Product Labels for Adobe Commerce as a Cloud Service

Product Labels adds badges ("Sale", "-20%", "New", "Out of stock", or your own images and shapes)
on top of product images in your Edge Delivery storefront. You create and schedule the labels in
the Commerce Admin, decide which products get each one with conditions, and the storefront paints
them on the product listing page, the product page, recommendations and any product card.

## What you get

- **Catalog > Product Labels** in the Commerce Admin: a grid of labels with bulk actions (enable,
  disable, duplicate, delete) and a form with a live preview.
- Three label types: **text**, **shape** (built-in badge shapes) and **image** (PNG, JPG, GIF or
  WebP up to 300 KB).
- A separate design for the **product page** and for **listings**, each with one of nine
  positions over the image.
- **Conditions** combined with _all_ or _any_, and nested groups (2 levels, 20 conditions):
  SKU, category, attribute, on sale (with a minimum discount), new (by a date attribute), stock
  status, bestsellers and quantity in stock.
- **Text variables** that change per product, such as `-{SAVE_PERCENT}%`.
- Schedule (show from / show until), priority, customer groups, store views, a tooltip, and
  "use for parent product" for configurable products.
- Global settings: maximum labels per product, layout, spacing, minimum discount to count as on
  sale, rounding of the discount percentage, and an out-of-stock-only label.
- A **Products** tab that lists the catalog products that match a label before you publish it.

## Requirements

| Requirement      | Details                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commerce edition | **Adobe Commerce as a Cloud Service (SaaS)**. Adobe Commerce on cloud infrastructure and on-premises (PaaS) are not supported; see [PaaS](#adobe-commerce-paas). |
| Admin UI SDK     | Enabled in the Admin, version 3.3.1 or later (required by App Management).                                                                                       |
| Storefront       | Edge Delivery Services storefront built on the Adobe Commerce boilerplate, with Catalog Service.                                                                 |
| Admin access     | An Admin user allowed to manage apps (App Management) and user roles.                                                                                            |

## Installation

### 1. Install the app from Adobe Exchange

1. Open the Product Labels page on Adobe Exchange and select **Install**.
2. Choose your organization. Exchange creates a dedicated App Builder environment for the app in
   that organization and deploys the app there; you do not need to create a project or run any
   tool.
3. Fill in the configuration page (see [Configuration](#configuration)) and confirm.

### 2. Enable the Admin UI SDK

In the Commerce Admin, go to **Stores > Configuration > Adobe Services > Admin UI SDK** and set
**Enable Admin UI SDK** to **Yes**.

### 3. Associate and install the app in Commerce

1. Go to **Apps > App Management**.
2. Select **Product Labels**, associate it with this Commerce instance and run **Install**.
   The installation step provisions the app's database and creates its indexes.
3. Open **Catalog > Product Labels**. The labels grid loads (empty on a new installation).

### 4. Give access to your Admin roles

The page and its actions are protected by an ACL resource. Roles with **All** resources already
have it. For other roles, go to **System > Permissions > User Roles**, open the role, and under
**Role Resources** check **Catalog > Product Labels**. Users without it do not see the menu, and
the app rejects their requests.

### 5. Add the labels to your storefront

Follow [Storefront setup](#storefront-setup).

## Configuration

These are the fields on the Adobe Exchange configuration page. None of them is a secret; the app
authenticates to Commerce with the credentials of the environment Exchange creates, never with a
password or token you type.

| Field                      | Example                                                       | What it is for                                                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commerce REST API base URL | `https://na1.api.commerce.adobe.com/<tenant-id>`              | Your instance's REST API, without `/V1` or a trailing slash. Used for customer groups, store views, orders and inventory (bestseller and quantity conditions), the Admin permission check, and Catalog Service (`/graphql`). The app only accepts `https://<region>.api.commerce.adobe.com` hosts. |
| Catalog Service view ID    | `0d2f4b1e-…`                                                  | The catalog view your storefront sends as `AC-View-ID`. Used by the **Products** tab.                                                                                                                                                                                                              |
| Storefront origins         | `https://www.example.com,https://*--my-repo--my-org.aem.live` | Origins allowed to read the labels from the browser (CORS), separated by commas. `*` stands for one host label.                                                                                                                                                                                    |
| Log level                  | `info`                                                        | Detail of the app's runtime logs.                                                                                                                                                                                                                                                                  |

## Storefront setup

The storefront part is a script and a stylesheet that you add to your Edge Delivery repository
(no build step). Download them from the public
[Product Labels storefront kit](../README.md) (this repository, MIT license),
using the release tag that matches the app version you have installed, and follow the guide in its
README. In short:

1. Copy `scripts/product-labels.js` and `styles/product-labels.css` to your storefront.
2. In **Catalog > Product Labels**, open **Settings** and copy the URL under **Connect your
   storefront**. Add it to your site configuration as `product-labels-endpoint`.
3. Add your storefront origins to the **Storefront origins** field.
4. Call `decorateLabels(container, product, mode)` where your blocks render a product image
   (product listing, product page, recommendations).

Labels change on the storefront within 5 minutes of saving them in the Admin (the public endpoint
and the browser both cache the response).

## Using Product Labels

### Create a label

1. Go to **Catalog > Product Labels** and select **New label**.
2. **General**: name, status, **Show from** / **Show until** (optional), **Priority** (0 shows
   first; 999, last), customer groups, store views, "hide if a label with higher priority
   applies", and "use for parent product".
3. **Product page** and **Category page**: type (text, shape or image), text and colors, size,
   position, link, alt text and advanced CSS. The preview shows the result on a sample product.
4. **Tooltip** (optional): text and colors, on all devices or desktop only.
5. **Conditions**: which products get the label (see below).
6. **Products**: check which catalog products match before saving.
7. Save. An active label inside its schedule reaches the storefront within 5 minutes.

### Conditions

With no conditions, the label applies to every product. Each condition can also be a **group**
with its own _all_ / _any_ mode, for example "on sale **and** (category _tshirts_ **or** SKU in a
list)".

| Condition         | Options                                                            |
| ----------------- | ------------------------------------------------------------------ |
| SKU               | is, is not, is one of (up to 50), contains                         |
| Category          | in, not in (category URL key)                                      |
| Attribute         | is, is not, contains, has a value, has no value                    |
| On sale           | yes (with a minimum discount %) or no                              |
| New               | a date attribute within the last N days (1–365)                    |
| Stock status      | in stock, out of stock                                             |
| Bestseller        | in, or not in, the top N products by units sold in the last N days |
| Quantity in stock | compared with a number (all sources added together)                |

Bestseller and quantity are calculated by the app from your orders and inventory; the rest are
evaluated in the shopper's browser with Catalog Service data.

### Text variables

| Variable          | Value                                   |
| ----------------- | --------------------------------------- |
| `{SAVE_PERCENT}`  | Discount percentage, without the % sign |
| `{SAVE_AMOUNT}`   | Discount amount                         |
| `{PRICE}`         | Regular price                           |
| `{SPECIAL_PRICE}` | Sale price (only when discounted)       |
| `{FINAL_PRICE}`   | Final price                             |
| `{SKU}`           | SKU                                     |
| `{ATTR:code}`     | Value of the attribute `code`           |
| `{BR}`            | Line break                              |

If a variable has no value for a product (it is not on sale, or lacks the attribute), the label is
not shown on that product. Prices use the storefront's language and the product's currency.
Saving a label with an unknown variable is rejected.

### Global settings

**Settings** in the grid applies to all labels:

| Setting                             | Default  | Effect                                                 |
| ----------------------------------- | -------- | ------------------------------------------------------ |
| Maximum labels per product          | 0        | 0 means no limit; the highest priorities are kept      |
| Several labels in the same position | Yes      | With No, each position shows only the highest priority |
| Layout in the same position         | Vertical | Stacked or in a row                                    |
| Spacing between labels              | 6 px     | Between labels that share a position                   |
| Minimum discount (amount and %)     | 0        | Below either one, "On sale" is not met                 |
| Rounding of the discount %          | Nearest  | For `{SAVE_PERCENT}`: nearest, down or up              |
| Out-of-stock label only             | No       | An out-of-stock product shows only the chosen label    |

### Customer groups and store views

- A label limited to customer groups is shown only to shoppers in those groups. The storefront
  learns the group from the authentication drop-in and repaints the labels when a shopper signs
  in or out. This personalizes the page; it is not access control, since the public endpoint
  returns every active label.
- A label limited to store views is shown only on those views of your storefront.

## Adobe Commerce (PaaS)

Product Labels runs only on **Adobe Commerce as a Cloud Service**. On Adobe Commerce on cloud
infrastructure or on-premises the app does not work, and installing it there is not supported:

|                   | Adobe Commerce as a Cloud Service (supported)          | Adobe Commerce PaaS (not supported)              |
| ----------------- | ------------------------------------------------------ | ------------------------------------------------ |
| REST API base URL | `https://<region>.api.commerce.adobe.com/<tenant-id>`  | `https://<your-domain>/rest/<store-view-code>`   |
| Authentication    | Adobe IMS (credentials of the App Builder environment) | Commerce integration (OAuth 1.0a) or IMS module  |
| Catalog Service   | Built in, at `<REST API base URL>/graphql`             | Separate service and endpoint                    |
| Admin menu        | Admin UI SDK, managed by Adobe                         | Admin UI SDK module installed and updated by you |

The app only sends its credentials to `*.api.commerce.adobe.com`, so a PaaS URL is rejected.

## Security and privacy

- Admin actions require the Admin user's Adobe session and the Product Labels ACL resource.
- The only public endpoint returns the active labels (read only) and answers browsers only from
  your storefront origins.
- Everything entered in the Admin is validated on the server: unknown fields are dropped, advanced
  CSS is sanitized (no `url()`, `expression()` or `@import`), links must be site paths or
  `http(s)`, and images are checked by content, type and extension (no SVG uploads).
- The storefront treats label data as text, never as HTML.
- The app stores labels, settings and uploaded images only; it does not store shopper data.

## Troubleshooting

| Symptom                                                    | Check                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No **Product Labels** menu                                 | Admin UI SDK enabled; app installed in **App Management**; your role has the ACL resource.                                                                                                                                                |
| The grid shows an error when loading                       | Run **Install** again in **App Management** (it provisions the database).                                                                                                                                                                 |
| "Your role is not allowed" on the page                     | Add the **Product Labels** resource to the role.                                                                                                                                                                                          |
| Customer groups, store views or the Products tab are empty | **Commerce REST API base URL** and **Catalog Service view ID** on the configuration page.                                                                                                                                                 |
| Labels do not appear on the storefront                     | `product-labels-endpoint` in the site configuration; the storefront origin is in **Storefront origins**; the label is active, inside its schedule and its conditions match (use the **Products** tab); wait up to 5 minutes after saving. |

## Pricing and license

- **USD 99 per production domain, one-time payment.** Includes the staging, development and testing
  environments of that store, and the updates of version 1.x.
- Each additional production domain needs its own license. Licenses cannot be resold, shared or
  transferred to another domain or company.
- Full terms: [End User License Agreement](eula.md).

## Support

- **Email:** [soporte@wolfsellers.com](mailto:soporte@wolfsellers.com) (Wolf Sellers)
- **Privacy policy:** [wolfsellers.com/aviso-de-privacidad](https://www.wolfsellers.com/aviso-de-privacidad/)
- **Storefront kit:** [github.com/wolfsellers/product-labels-eds](https://github.com/wolfsellers/product-labels-eds) (MIT license)
