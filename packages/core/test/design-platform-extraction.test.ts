import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type SiteConfig } from "@siteindex/shared";
import { afterEach, describe, expect, it } from "vitest";
import { launchChromium, type BrowserPage, type BrowserSession } from "../src/browser/automation";
import { cleanFontFamilyStack } from "../src/jobs/design-helpers";
import { runDesign } from "../src/jobs/design";

const TEMP_ROOTS: string[] = [];

async function makeTempProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-design-platform-"));
  TEMP_ROOTS.push(root);
  await mkdir(path.join(root, PATHS.index), { recursive: true });
  return root;
}

async function startHtmlServer(
  handler: (req: IncomingMessage, res: ServerResponse, baseUrl: string) => void,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  let baseUrl = "";
  const server = createServer((req, res) => handler(req, res, baseUrl));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind local test HTTP server");
  baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

afterEach(async () => {
  await Promise.all(TEMP_ROOTS.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("cross-platform design extraction optimizations", () => {
  it("cleans Next.js hashed font family stacks and strips Fallback entries", () => {
    expect(cleanFontFamilyStack("__Poppins_3fcb8b, __Poppins_Fallback_3fcb8b, sans-serif"))
      .toBe("Poppins, sans-serif");
    expect(cleanFontFamilyStack("__Open_Sans_fcb175, __Open_Sans_Fallback_fcb175, ui-sans-serif, sans-serif"))
      .toBe('"Open Sans", ui-sans-serif, sans-serif');
    expect(cleanFontFamilyStack("Lora, Georgia, serif"))
      .toBe("Lora, Georgia, serif");
  });

  it("handles secondary target 404 errors with fallback discovery and preserves home failure error contract", async () => {
    const projectPath = await makeTempProject();
    const visited: string[] = [];
    const baseSample = {
      variables: { "--color-primary": "#1f5f4b", "--osano-button-bg": "#ff00ff", "--cc-btn-primary-bg": "#00ffff" },
      colors: [{ value: "rgb(31, 95, 75)", count: 5 }],
      roles: {
        primary: { value: "#1f5f4b", source: "--color-primary", confidence: 0.98 },
        secondary: null, text: { value: "#1a1a1a", source: "body", confidence: 0.92 }, text_muted: null,
        background: { value: "#ffffff", source: "body", confidence: 0.92 }, surface: null, border: null, sale: null, link: null,
      },
      fonts: { heading: "__Poppins_3fcb8b, __Poppins_Fallback_3fcb8b, sans-serif", body: "__Open_Sans_fcb175, __Open_Sans_Fallback_fcb175, sans-serif", mono: null },
      scale: { h1: { size: "40px", weight: 700, line_height: "48px" } },
      spacing: [{ value: "16px", count: 6 }],
      radius: [{ value: "8px", count: 4 }],
      shadow: [],
      buttons: {
        primary: { background: "rgb(80, 80, 80)", text_color: "rgb(255, 255, 255)", border: null, border_radius: "0px 5px 5px 0px", padding: "0px", font_size: "12px", font_weight: 600 },
        secondary: null,
        outline: null,
      },
      buttonPriorities: { primary: 60 },
      components: { button: { background: "rgb(80, 80, 80)" } },
      logo: "https://shop.example.test/logo.svg",
      favicon: "https://shop.example.test/favicon-32x32.png",
      discoveredLinks: {
        categories: [
          "https://shop.example.test/collections/stale-404",
          "https://shop.example.test/collections/garden",
        ],
        products: [
          "https://shop.example.test/products/missing-item",
        ],
      },
    };
    const categorySample = {
      ...baseSample,
      scale: { h1: { size: "28px", weight: 600, line_height: "36px" }, h3: { size: "20px", weight: 600, line_height: "28px" } },
      buttons: {
        primary: { background: "rgb(31, 95, 75)", text_color: "rgb(255, 255, 255)", border: null, border_radius: "6px", padding: "12px 24px", font_size: "15px", font_weight: 600 },
        secondary: null,
        outline: null,
      },
      buttonPriorities: { primary: 350 },
      discoveredLinks: { categories: [], products: [] },
    };

    const createMockBrowser = (failHome = false): BrowserSession => ({
      newPage: async (): Promise<BrowserPage> => {
        let currentUrl = "";
        return {
          goto: async (url) => {
            visited.push(url);
            currentUrl = url;
            if (failHome && url === "https://shop.example.test") {
              return { status: () => 503 };
            }
            if (url.endsWith("/stale-404") || url.endsWith("/missing-item")) {
              return { status: () => 404 };
            }
            return { status: () => 200 };
          },
          setViewportSize: async () => undefined,
          screenshot: async ({ path: filePath }) => {
            const buf = Buffer.from("png-bytes");
            await writeFile(filePath, buf);
            return buf;
          },
          evaluate: async <T>() => (currentUrl.endsWith("/garden") ? categorySample : baseSample) as unknown as T,
          locator: () => ({ innerText: async () => "", count: async () => 0 }),
          close: async () => undefined,
        };
      },
      close: async () => undefined,
    });

    const config = { domain: "shop.example.test", base_url: "https://shop.example.test" } as SiteConfig;

    await expect(runDesign({
      projectPath,
      config,
      executablePath: "synthetic-chrome",
      launchBrowser: async () => createMockBrowser(true),
    })).rejects.toMatchObject({ code: "FEED_FETCH_FAILED", message: "无法打开首页。" });

    visited.length = 0;
    const result = await runDesign({
      projectPath,
      config,
      executablePath: "synthetic-chrome",
      launchBrowser: async () => createMockBrowser(false),
      extractedAt: "2026-12-25T00:00:00.000Z",
    });

    expect(visited).toEqual([
      "https://shop.example.test",
      "https://shop.example.test/collections/stale-404",
      "https://shop.example.test/collections/garden",
      "https://shop.example.test/products/missing-item",
    ]);
    expect(result.targets).toBe(2);
    expect(result.screenshots).toBe(4);
    expect(result.tokens.source_pages).toEqual([
      "https://shop.example.test",
      "https://shop.example.test/collections/garden",
    ]);
    expect(result.tokens.css_variables).toEqual({ "--color-primary": "#1f5f4b" });
    expect(result.tokens.typography.font_families).toEqual({
      heading: "Poppins, sans-serif",
      body: '"Open Sans", sans-serif',
    });
    // 保留 home 的 h1 字号，不被后续页面的小 h1 覆盖，同时补齐 home 缺失的 h3
    expect(result.tokens.typography.scale.h1?.size).toBe("40px");
    expect(result.tokens.typography.scale.h3?.size).toBe("20px");
    // 跨页优先选择高优先级主按钮而非首页 0 内边距拼接按钮
    expect(result.tokens.buttons?.primary).toMatchObject({
      background: "rgb(31, 95, 75)",
      padding: "12px 24px",
      border_radius: "6px",
    });
  });

  it.skipIf(!process.env.SITEINDEX_TEST_BROWSER)(
    "discovers 3 pages from home DOM, filters cookie/a11y noise, parses Shopify RGB triplets, cleans Next.js fonts and extracts JSON-LD logo",
    async () => {
      const projectPath = await makeTempProject();
      const routes: Record<string, { status?: number; contentType?: string; body: (baseUrl: string) => string }> = {
        "/theme.css": {
          contentType: "text/css; charset=utf-8",
          body: () => `
            :root {
              --osano-button-bg: #ff00aa;
              --cc-bg: #101820;
              --cc-btn-primary-bg: #00d084;
              --tw-ring-color: rgba(59, 130, 246, 0.5);
              --color-brand-base: 61 132 255;
              --coll-card-bg-color: #efefef;
              --card-highlight-bg-color: 246 243 238;
              --card-highlight-border-color: #ded9cf;
              --sale-label-bg-color: 223 2 1 / 1.0;
            }
            body {
              --btn-bg-color: 232 104 38;
              --btn-bg-hover-color: 204 86 24;
              --btn-alt-text-color: 36 94 78;
              margin: 0;
              color: #1d2321;
              font-family: "__Open_Sans_fcb175", "__Open_Sans_Fallback_fcb175", ui-sans-serif, sans-serif;
              font-size: 16px;
              line-height: 24px;
            }
            .skip-link { position: absolute; left: 0; top: 0; background: #ff0099; color: #ffffff; padding: 8px 16px; }
            .osano-cm-window, #cc-main { background: #101820; color: #ffffff; padding: 16px; }
            .osano-cm-accept { background: #00d084; color: #000; padding: 10px 20px; }
            .topbar { background: #1d2321; padding: 12.5px 16px; margin-top: -1px; }
            .topbar a { color: #ffffff; }
            header { padding: 12.5px 24px; border-bottom: 1px solid #ded9cf; margin-bottom: 5.63px; }
            nav ul.mega-menu img { width: 80px; height: 80px; }
            h1, h2, h3 { font-family: "__Poppins_3fcb8b", "__Poppins_Fallback_3fcb8b", sans-serif; margin: 5.63px 0 12.5px 0; }
            main {
              max-width: 960px;
              margin: -1px 240px 24px 240px;
              padding: 24px;
            }
            .hero-title { font-size: 42px; font-weight: 700; line-height: 50px; margin: 16px 0; }
            .muted-note { color: #68706c; margin: 5.63px 0 12.5px 0; }
            .prose a { color: #1d6b57; }
            .product-card {
              background: rgb(246, 243, 238);
              border: 1px solid #ded9cf;
              border-radius: 10px;
              padding: 12.5px 16px;
              margin-bottom: -1px;
              box-shadow: rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(29, 35, 33, 0.08) 0px 4px 12px 0px;
            }
            .noop-shadow {
              box-shadow: rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px;
            }
            .price--on-sale { color: #1d2321; }
            .product-label--sale { background: rgb(223, 2, 1); color: #ffffff; padding: 4px 8px; border-radius: 4px; }
            .footer-subscribe-btn {
              background: #333836;
              color: #ffffff;
              border: 0;
              padding: 0px;
              width: 110px;
              height: 38px;
              border-radius: 0px 5px 5px 0px;
              font-size: 12px;
              font-weight: 600;
            }
            .add-to-cart-btn {
              background: rgb(232, 104, 38);
              color: #ffffff;
              border: 0;
              padding: 14px 28px;
              border-radius: 8px;
              font-size: 16px;
              font-weight: 600;
            }
            .btn--outline {
              background: transparent;
              color: #1d2321;
              border: 1px solid #1d2321;
              padding: 10px 20px;
              border-radius: 8px;
              font-size: 14px;
              font-weight: 600;
            }
          `,
        },
        "/": {
          body: (baseUrl) => `<!doctype html>
            <html lang="en">
              <head>
                <meta charset="utf-8">
                <title>Synthetic Garden Supply</title>
                <link rel="icon" sizes="16x16" href="/favicon-16x16.png">
                <link rel="icon" sizes="32x32" href="/favicon-32x32.png">
                <link rel="stylesheet" href="/theme.css">
                <script type="application/ld+json">
                  {
                    "@context": "https://schema.org",
                    "@graph": [
                      {
                        "@type": "Organization",
                        "name": "Synthetic Garden Supply",
                        "logo": { "url": "${baseUrl.replace(/\//g, "\\/")}\\/assets\\/brand-logo.svg" }
                      }
                    ]
                  }
                </script>
              </head>
              <body>
                <a class="skip-link" href="#main">Skip to content</a>
                <div class="osano-cm-window"><button class="osano-cm-accept" type="button">Accept Cookies</button></div>
                <div class="topbar"><a href="/pages/shipping">Free shipping announcement</a></div>
                <header>
                  <a class="brand-wordmark" href="/">Synthetic Garden</a>
                  <nav>
                    <ul class="mega-menu">
                      <li><a href="/collections/all">All</a></li>
                      <li><a href="/pages/about">About</a></li>
                      <li>
                        <a href="/collections/cedar-feeders">Cedar Feeders</a>
                        <div class="dropdown"><img src="/assets/menu-product-thumb.jpg" alt="Featured thumb"></div>
                      </li>
                    </ul>
                  </nav>
                </header>
                <main id="main">
                  <h1 class="hero-title">Crafted Outdoor Essentials</h1>
                  <p class="prose">Read our <a href="/collections/cedar-feeders">seasonal collection guide</a>.</p>
                  <p class="muted-note">Handcrafted weather-resistant cedar.</p>
                  <div class="noop-shadow"> Featured</div>
                  <div class="product-card">
                    <a href="/products/gift-card">Gift Card</a>
                  </div>
                </main>
                <footer>
                  <form action="/newsletter">
                    <button class="footer-subscribe-btn" type="submit">SUBSCRIBE</button>
                  </form>
                </footer>
              </body>
            </html>`,
        },
        "/collections/cedar-feeders": {
          body: () => `<!doctype html>
            <html lang="en">
              <head><meta charset="utf-8"><title>Cedar Feeders</title><link rel="stylesheet" href="/theme.css"></head>
              <body>
                <main>
                  <h1 style="font-size: 30px; line-height: 38px;">Cedar Feeders</h1>
                  <h4 style="font-size: 18px; font-weight: 600; line-height: 26px;">Weatherproof Series</h4>
                  <article class="product-card">
                    <span class="product-label--sale">Save 20%</span>
                    <a class="product-item-link" href="/products/classic-cedar-hopper">Classic Cedar Hopper</a>
                  </article>
                </main>
              </body>
            </html>`,
        },
        "/products/classic-cedar-hopper": {
          body: () => `<!doctype html>
            <html lang="en">
              <head><meta charset="utf-8"><title>Classic Cedar Hopper</title><link rel="stylesheet" href="/theme.css"></head>
              <body>
                <main>
                  <h1 style="font-size: 28px; line-height: 36px;">Classic Cedar Hopper</h1>
                  <div class="price price--on-sale">$49.00</div>
                  <span class="product-label--sale">Sale</span>
                  <figcaption class="caption" style="font-size: 12px; line-height: 16px;"> Cedar wood grain detail</figcaption>
                  <form action="/cart/add" method="post">
                    <button class="add-to-cart-btn" type="submit" name="add">Add to Cart</button>
                    <button class="btn--outline" type="button">Compare</button>
                  </form>
                </main>
              </body>
            </html>`,
        },
      };

      const server = await startHtmlServer((req, res, baseUrl) => {
        const pathname = new URL(req.url ?? "/", baseUrl).pathname;
        const route = routes[pathname];
        if (!route) {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("Not Found");
          return;
        }
        res.writeHead(route.status ?? 200, { "content-type": route.contentType ?? "text/html; charset=utf-8" });
        res.end(route.body(baseUrl));
      });

      try {
        const result = await runDesign({
          projectPath,
          config: { domain: "garden.example.test", base_url: server.baseUrl } as SiteConfig,
          executablePath: process.env.SITEINDEX_TEST_BROWSER!,
          launchBrowser: launchChromium,
          extractedAt: "2026-12-25T00:00:00.000Z",
        });

        // 1. 未同步项目仅凭首页 URL 自动发现分类页 + 真实产品页（跳过 /collections/all、/pages/about 与 gift-card）
        expect(result.targets).toBe(3);
        expect(result.screenshots).toBe(6);
        expect(result.tokens.source_pages).toEqual([
          server.baseUrl,
          `${server.baseUrl}/collections/cedar-feeders`,
          `${server.baseUrl}/products/classic-cedar-hopper`,
        ]);

        // 2. 第三方 Cookie 变量完全剔除，不污染 css_variables 与角色
        expect(Object.keys(result.tokens.css_variables).some((k) => k.startsWith("--osano") || k.startsWith("--cc-") || k.startsWith("--tw-"))).toBe(false);

        // 3. Shopify 空格 RGB 三元组正确解析，死模板变量 --color-brand-base (61 132 255) 不劫持主色，页面透明画布回退白底
        expect(result.tokens.color.roles?.primary).toMatchObject({
          value: "rgb(232, 104, 38)",
          source: "--btn-bg-color",
        });
        expect(result.tokens.color.roles?.secondary).toMatchObject({
          value: "rgb(36, 94, 78)",
          source: "--btn-alt-text-color",
        });
        expect(result.tokens.color.roles?.background).toEqual({
          value: "rgb(255, 255, 255)",
          source: "document",
          confidence: 0.85,
        });
        expect(result.tokens.color.roles?.surface).toMatchObject({
          value: "rgb(246, 243, 238)",
          source: "--card-highlight-bg-color",
        });
        expect(result.tokens.color.roles?.sale).toMatchObject({
          value: "rgb(223, 2, 1)",
          source: "--sale-label-bg-color",
        });
        // 顶栏白字公告链接与 .skip-link 不劫持正文链接色
        expect(result.tokens.color.roles?.link?.value).toBe("rgb(29, 107, 87)");

        // 4. 详情页真实加购按钮优先于首页页脚 0 内边距 SUBSCRIBE 按钮，悬停色从主题变量回退
        expect(result.tokens.buttons?.primary).toMatchObject({
          background: "rgb(232, 104, 38)",
          padding: "14px 28px",
          border_radius: "8px",
          hover_background: "rgb(204, 86, 24)",
        });
        expect(result.tokens.buttons?.outline?.border).toContain("solid");

        // 5. Next.js 哈希字体名还原，保留首页大号 h1 并由子页补齐 h4 / caption
        expect(result.tokens.typography.font_families).toEqual({
          heading: "Poppins, sans-serif",
          body: '"Open Sans", ui-sans-serif, sans-serif',
        });
        expect(result.tokens.typography.scale.h1?.size).toBe("42px");
        expect(result.tokens.typography.scale.h4?.size).toBe("18px");
        expect(result.tokens.typography.scale.caption?.size).toBe("12px");

        // 6. 排除导航下拉菜单商品缩略图，回退提取 JSON-LD Organization.logo；Favicon 优选 >=32
        expect(result.tokens.assets.logo).toBe(`${server.baseUrl}/assets/brand-logo.svg`);
        expect(result.tokens.assets.favicon).toBe(`${server.baseUrl}/favicon-32x32.png`);

        // 7. spacing 过滤负值 (-1px)、超宽自动居中边距 (240px) 与小数噪音 (5.63px)，保留整数与 .5；shadow 剥离全透明占位层
        expect(result.tokens.spacing).not.toContain("-1px");
        expect(result.tokens.spacing).not.toContain("240px");
        expect(result.tokens.spacing).not.toContain("5.63px");
        expect(result.tokens.spacing).toContain("12.5px");
        expect(result.tokens.shadow).toEqual(["rgba(29, 35, 33, 0.08) 0px 4px 12px 0px"]);

        const brandDoc = await readFile(path.join(projectPath, PATHS.designBrand), "utf8");
        expect(brandDoc).toContain("采样页面：3 个");
      } finally {
        await server.close();
      }
    },
    45_000,
  );

  it.skipIf(!process.env.SITEINDEX_TEST_BROWSER)(
    "ignores unrendered generic --color-brand-base in favor of rendered .bg-primary theme variable and picks sale badge background over white badge text",
    async () => {
      const projectPath = await makeTempProject();
      const server = await startHtmlServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8">
              <title>Headless Showroom</title>
              <style>
                :root {
                  --color-brand-base: 61 132 255;
                  --showroom-forest: #1f4d3a;
                  --showroom-cream: #faf7f2;
                  --showroom-ink: #1e2421;
                }
                body { margin: 0; background: var(--showroom-cream); color: var(--showroom-ink); font-family: sans-serif; }
                .bg-primary { background: var(--showroom-forest); color: #ffffff; padding: 12px 24px; border: 0; border-radius: 6px; }
                .price--on-sale { color: #1e2421; }
                .badge-sale { display: inline-block; background: #c92a2a; color: #ffffff; padding: 4px 8px; }
              </style>
            </head>
            <body>
              <main style="padding: 24px;">
                <h1>Showroom Collection</h1>
                <div class="price price--on-sale">$120.00</div>
                <span class="badge-sale">SALE -25%</span>
                <button class="bg-primary" type="submit">Shop Collection</button>
              </main>
            </body>
          </html>`);
      });

      try {
        const result = await runDesign({
          projectPath,
          config: { domain: "showroom.example.test", base_url: server.baseUrl } as SiteConfig,
          executablePath: process.env.SITEINDEX_TEST_BROWSER!,
          launchBrowser: launchChromium,
        });

        // 未实际渲染的模板残留蓝色 61 132 255 让位给真实渲染的 --showroom-forest
        expect(result.tokens.color.roles?.primary).toMatchObject({
          value: "#1f4d3a",
          source: "--showroom-forest",
        });
        // 红底白字徽章提取红底 rgb(201, 42, 42)，不误取普通黑字价格或白字
        expect(result.tokens.color.roles?.sale).toMatchObject({
          value: "rgb(201, 42, 42)",
        });
      } finally {
        await server.close();
      }
    },
    30_000,
  );

  it.skipIf(!process.env.SITEINDEX_TEST_BROWSER)(
    "deduplicates primary/secondary across pages, ignores icon-only carousel arrows for outline/secondary, and upgrades body-sized SEO h1",
    async () => {
      const projectPath = await makeTempProject();
      const routes: Record<string, (baseUrl: string) => string> = {
        "/": () => `<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8">
              <title>Store Home</title>
              <style>
                body { margin: 0; background: #ffffff; color: #222222; font: 400 16px/24px sans-serif; }
                h1.seo-blurb { font-size: 16px; font-weight: 400; line-height: 24px; }
                h2 { font-size: 30px; font-weight: 700; line-height: 38px; }
                .slider-arrow {
                  width: 40px; height: 40px; padding: 0px; font-size: 0px;
                  background: transparent; border: 1px solid #cccccc; border-radius: 50%;
                }
                .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; }
                .hero-cta { background: #18604a; color: #ffffff; border: 0; padding: 12px 24px; border-radius: 6px; font-size: 15px; }
                .subscribe-addon {
                  width: 100px; height: 36px; padding: 0px; border: 0;
                  border-radius: 0px 5px 5px 0px; background: #c98a1e; color: #ffffff; font-size: 12px;
                }
              </style>
            </head>
            <body>
              <header><nav><a href="/collections/featured">Featured</a></nav></header>
              <main style="padding: 24px;">
                <button class="slider-arrow" type="button"><span class="sr-only">Next slide</span><svg width="16" height="16"></svg></button>
                <h2>Handcrafted Timber</h2>
                <button class="hero-cta" type="button">Explore</button>
                <h1 class="seo-blurb">Welcome to our online timber workshop and outdoor goods store.</h1>
              </main>
              <footer>
                <form action="/subscribe"><button class="subscribe-addon" type="submit">JOIN</button></form>
              </footer>
            </body>
          </html>`,
        "/collections/featured": () => `<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8">
              <title>Featured Collection</title>
              <style>
                body { margin: 0; background: #ffffff; color: #222222; font: 400 16px/24px sans-serif; }
                h1 { font-size: 34px; font-weight: 700; line-height: 42px; }
              </style>
            </head>
            <body>
              <main style="padding: 24px;">
                <h1>Featured Timber Collection</h1>
                <a class="product-item-link" href="/products/oak-bench">Oak Bench</a>
              </main>
            </body>
          </html>`,
        "/products/oak-bench": () => `<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8">
              <title>Oak Bench</title>
              <style>
                body { margin: 0; background: #ffffff; color: #222222; font: 400 16px/24px sans-serif; }
                h1 { font-size: 30px; font-weight: 700; line-height: 38px; }
                .action.primary.tocart {
                  background: #18604a; color: #ffffff; border: 0; padding: 14px 28px; border-radius: 6px; font-size: 16px; font-weight: 600;
                }
                .subscribe-addon {
                  width: 100px; height: 36px; padding: 0px; border: 0;
                  border-radius: 0px 5px 5px 0px; background: #c98a1e; color: #ffffff; font-size: 12px;
                }
              </style>
            </head>
            <body>
              <main style="padding: 24px;">
                <h1>Solid Oak Bench</h1>
                <button class="action primary tocart" type="submit">Add to Cart</button>
              </main>
              <footer>
                <form action="/subscribe"><button class="subscribe-addon" type="submit">JOIN</button></form>
              </footer>
            </body>
          </html>`,
      };

      const server = await startHtmlServer((req, res, baseUrl) => {
        const pathname = new URL(req.url ?? "/", baseUrl).pathname;
        const render = routes[pathname];
        if (!render) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(render(baseUrl));
      });

      try {
        const result = await runDesign({
          projectPath,
          config: { domain: "timber.example.test", base_url: server.baseUrl } as SiteConfig,
          executablePath: process.env.SITEINDEX_TEST_BROWSER!,
          launchBrowser: launchChromium,
        });

        // 1. 详情页真加购按钮 (0.91) 击败首页降权订阅按钮 (0.83) 成为主色；次色自动排除同 RGB 主色，落到次级品牌强调色且绝不重复
        expect(result.tokens.color.roles?.primary?.value).toBe("rgb(24, 96, 74)");
        expect(result.tokens.color.roles?.primary?.confidence).toBeGreaterThanOrEqual(0.91);
        expect(result.tokens.color.roles?.secondary?.value).toBe("rgb(201, 138, 30)");
        expect(result.tokens.color.primary).not.toBe(result.tokens.color.secondary);

        // 2. 纯图标无文字轮播箭头 (font-size: 0px, border-radius: 50%) 不被误判为 outline 按钮
        expect(result.tokens.buttons?.outline).toBeNull();

        // 3. 首页 16px (<= body 16px) 的 SEO 描述 h1 自动升级为分类页真正的 34px h1
        expect(result.tokens.typography.scale.h1?.size).toBe("34px");
      } finally {
        await server.close();
      }
    },
    45_000,
  );
});
