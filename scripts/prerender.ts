/**
 * Static Site Generation (SSG) & Prerender Engine for Float
 * 
 * Generates SEO-optimized, pre-rendered static HTML files for:
 * 1. The Landing Page (dist/index.html)
 * 2. The Blog Index (dist/blog/index.html)
 * 3. Every Blog Post (dist/blog/<slug>/index.html), plus dist/blog/404.html for unknown slugs
 * 4. Comprehensive sitemap.xml with accurate change frequencies & priorities
 * 5. robots.txt allowing search bots and pointing to sitemap.xml
 * 
 * Each pre-rendered page includes:
 * - Full readable semantic HTML in #root
 * - Dedicated <title> and <meta name="description">
 * - Dedicated OpenGraph & Twitter Card tags (rich social sharing cards)
 * - Canonical URLs
 * - Schema.org JSON-LD Article/Product structured data for rich Google snippets
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Polyfill minimal browser globals for SSR rendering of components
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
    key: () => null,
    length: 0,
  } satisfies Storage;
}

// Import components and data
import {
  BLOG_HEAD,
  BLOG_PATH,
  BLOG_POSTS,
  HOME_HEAD,
  LEGAL_HEAD,
  LEGAL_PATH,
  POST_NOT_FOUND_HEAD,
  PageHead,
  SITE_URL,
  postHead,
  postPath,
} from '../src/data/blogPosts.ts';
import { LandingPage } from '../src/components/LandingPage.tsx';
import { BlogIndex } from '../src/components/BlogIndex.tsx';
import { BlogPostNotFound, BlogPostView } from '../src/components/BlogPostView.tsx';
import { LegalPage, LEGAL_UPDATED } from '../src/components/LegalPage.tsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const BASE_URL = SITE_URL;

type PageMetadata = PageHead & {
  ogType?: 'website' | 'article';
  ogImage?: string;
  publishedTime?: string;
  modifiedTime?: string;
  authorName?: string;
  category?: string;
  keywords?: string[];
  structuredData?: object;
};

function injectMetadataAndContent(
  templateHtml: string,
  meta: PageMetadata,
  bodyHtml: string
): string {
  let html = templateHtml;

  // 1. Replace <title>
  html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${meta.title}</title>`);

  // 2. Build custom meta tags
  const tags: string[] = [
    `<meta name="description" content="${meta.description.replace(/"/g, '&quot;')}" />`,
    ...('canonical' in meta
      ? [`<link rel="canonical" href="${meta.canonical}" />`, `<meta property="og:url" content="${meta.canonical}" />`]
      : ['<meta name="robots" content="noindex" />']),
    `<meta property="og:title" content="${meta.title.replace(/"/g, '&quot;')}" />`,
    `<meta property="og:description" content="${meta.description.replace(/"/g, '&quot;')}" />`,
    `<meta property="og:type" content="${meta.ogType || 'website'}" />`,
    `<meta property="og:image" content="${meta.ogImage || `${BASE_URL}/og.png`}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${meta.title.replace(/"/g, '&quot;')}" />`,
    `<meta name="twitter:description" content="${meta.description.replace(/"/g, '&quot;')}" />`,
    `<meta name="twitter:image" content="${meta.ogImage || `${BASE_URL}/og.png`}" />`,
  ];

  if (meta.keywords && meta.keywords.length > 0) {
    tags.push(`<meta name="keywords" content="${meta.keywords.join(', ').replace(/"/g, '&quot;')}" />`);
  }

  if (meta.publishedTime) {
    tags.push(`<meta property="article:published_time" content="${meta.publishedTime}" />`);
  }

  if (meta.modifiedTime) {
    tags.push(`<meta property="article:modified_time" content="${meta.modifiedTime}" />`);
  }

  if (meta.authorName) {
    tags.push(`<meta property="article:author" content="${meta.authorName}" />`);
  }

  if (meta.category) {
    tags.push(`<meta property="article:section" content="${meta.category}" />`);
  }

  if (meta.structuredData) {
    tags.push(`<script type="application/ld+json">${JSON.stringify(meta.structuredData, null, 2)}</script>`);
  }

  // Remove existing generic og & description tags from template to avoid duplicates
  html = html
    .replace(/<meta name="description"[^>]*>/gi, '')
    .replace(/<meta property="og:title"[^>]*>/gi, '')
    .replace(/<meta property="og:description"[^>]*>/gi, '')
    .replace(/<meta property="og:image(:width|:height)?"[^>]*>/gi, '')
    .replace(/<meta property="og:url"[^>]*>/gi, '')
    .replace(/<meta property="og:type"[^>]*>/gi, '')
    .replace(/<meta name="twitter:card"[^>]*>/gi, '')
    .replace(/<meta name="twitter:title"[^>]*>/gi, '')
    .replace(/<meta name="twitter:description"[^>]*>/gi, '')
    .replace(/<meta name="twitter:image"[^>]*>/gi, '')
    .replace(/<link rel="canonical"[^>]*>/gi, '');

  // For articles and blog index, strip video player tags so social cards display the article card
  if (meta.ogType === 'article' || !('canonical' in meta) || meta.canonical.includes(BLOG_PATH)) {
    html = html
      .replace(/<meta property="og:video"[^>]*>/gi, '')
      .replace(/<meta property="og:video:type"[^>]*>/gi, '')
      .replace(/<meta property="og:video:width"[^>]*>/gi, '')
      .replace(/<meta property="og:video:height"[^>]*>/gi, '')
      .replace(/<meta name="twitter:player"[^>]*>/gi, '')
      .replace(/<meta name="twitter:player:width"[^>]*>/gi, '')
      .replace(/<meta name="twitter:player:height"[^>]*>/gi, '');
  }

  // Inject meta tags right before </head>
  html = html.replace('</head>', () => `  ${tags.join('\n    ')}\n  </head>`);

  // Inject rendered body into <div id="root"> using a replacer function to avoid interpreting "$" in bodyHtml
  html = html.replace(
    /(<div id="root"[^>]*>)[\s\S]*?(<\/div>)/i,
    (_match, p1, p2) => `${p1}${bodyHtml}${p2}`
  );

  return html;
}

function writeHtmlFile(targetPath: string, content: string) {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(targetPath, content, 'utf8');
}

async function runPrerender() {
  console.log('🚀 Starting Float SEO Prerender & SSG build...');

  const templatePath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(templatePath)) {
    throw new Error(`dist/index.html not found! Run "vite build" before prerendering.`);
  }

  const templateHtml = fs.readFileSync(templatePath, 'utf8');
  if (!/<div id="root"[^>]*><\/div>/.test(templateHtml)) {
    throw new Error('dist/index.html is already prerendered. Run "vite build" again before prerendering.');
  }
  const urlsForSitemap: Array<{ loc: string; lastmod: string; changefreq: string; priority: string }> = [];

  console.log('📄 Prerendering Landing Page (/)...');
  const landingMarkup = renderToStaticMarkup(
    React.createElement(LandingPage, {
      onOpenAppFullscreen: () => {},
      onOpenBlog: () => {},
      onSelectBlogPost: () => {},
    })
  );

  const landingStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Float',
    operatingSystem: 'macOS 11.0 or later',
    applicationCategory: 'ProductivityApplication',
    description: 'A floating desktop scratchpad for macOS with a global hotkey, full-screen space pinning, and plain markdown storage.',
    offers: [
      {
        '@type': 'Offer',
        name: 'Float',
        price: '0',
        priceCurrency: 'USD',
        url: 'https://github.com/Rohithgilla12/float/releases/latest',
      },
      {
        '@type': 'Offer',
        name: 'Float Pro',
        price: '4.99',
        priceCurrency: 'USD',
        url: 'https://float.gilla.fun/#pricing',
      },
    ],
    author: {
      '@type': 'Person',
      name: 'Rohith Gilla',
      url: 'https://gilla.fun',
    },
  };

  const landingHtml = injectMetadataAndContent(
    templateHtml,
    {
      ...HOME_HEAD,
      ogType: 'website',
      ogImage: `${BASE_URL}/og.png`,
      structuredData: landingStructuredData,
    },
    landingMarkup
  );

  writeHtmlFile(path.join(DIST_DIR, 'index.html'), landingHtml);
  urlsForSitemap.push({
    loc: `${BASE_URL}/`,
    lastmod: new Date().toISOString().split('T')[0],
    changefreq: 'weekly',
    priority: '1.0',
  });

  console.log('📚 Prerendering Blog Index (/blog)...');
  const blogIndexMarkup = renderToStaticMarkup(
    React.createElement(BlogIndex, {
      onSelectPost: () => {},
      onBackToLanding: () => {},
    })
  );

  const blogIndexStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: 'Float Blog',
    description: 'In-depth architectural guides, macOS window management breakdowns, and scratchpad comparisons for keyboard-driven power users.',
    url: `${BASE_URL}${BLOG_PATH}`,
    publisher: {
      '@type': 'Organization',
      name: 'Float',
      logo: {
        '@type': 'ImageObject',
        url: `${BASE_URL}/favicon.png`,
      },
    },
    blogPost: BLOG_POSTS.map(post => ({
      '@type': 'BlogPosting',
      headline: post.title,
      description: post.description,
      url: `${BASE_URL}${postPath(post.slug)}`,
      datePublished: post.published,
      dateModified: post.updated,
    })),
  };

  const blogIndexHtml = injectMetadataAndContent(
    templateHtml,
    {
      ...BLOG_HEAD,
      ogType: 'website',
      ogImage: `${BASE_URL}/og.png`,
      structuredData: blogIndexStructuredData,
    },
    blogIndexMarkup
  );

  writeHtmlFile(path.join(DIST_DIR, 'blog', 'index.html'), blogIndexHtml);
  urlsForSitemap.push({
    loc: `${BASE_URL}${BLOG_PATH}`,
    lastmod: BLOG_POSTS.map(p => p.updated).sort().at(-1)!,
    changefreq: 'daily',
    priority: '0.8',
  });

  for (const post of BLOG_POSTS) {
    console.log(`📝 Prerendering Article: /blog/${post.slug}...`);
    const postMarkup = renderToStaticMarkup(
      React.createElement(BlogPostView, {
        post,
        onBackToBlog: () => {},
        onBackToHome: () => {},
      })
    );

    const postStructuredData = {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': `${BASE_URL}${postPath(post.slug)}`,
      },
      headline: post.title,
      description: post.description,
      image: `${BASE_URL}/icon.png`,
      author: {
        '@type': 'Person',
        name: post.author.name,
      },
      publisher: {
        '@type': 'Organization',
        name: 'Float',
        logo: {
          '@type': 'ImageObject',
          url: `${BASE_URL}/favicon.png`,
        },
      },
      datePublished: post.published,
      dateModified: post.updated,
      keywords: [post.targetKeyword, ...post.secondaryKeywords].join(', '),
      articleSection: post.category,
    };

    const postHtml = injectMetadataAndContent(
      templateHtml,
      {
        ...postHead(post),
        ogType: 'article',
        ogImage: `${BASE_URL}/og.png`,
        publishedTime: `${post.published}T00:00:00Z`,
        modifiedTime: `${post.updated}T00:00:00Z`,
        authorName: post.author.name,
        category: post.category,
        keywords: [post.targetKeyword, ...post.secondaryKeywords],
        structuredData: postStructuredData,
      },
      postMarkup
    );

    writeHtmlFile(path.join(DIST_DIR, 'blog', post.slug, 'index.html'), postHtml);
    urlsForSitemap.push({
      loc: `${BASE_URL}${postPath(post.slug)}`,
      lastmod: post.updated,
      changefreq: 'monthly',
      priority: '0.8',
    });
  }

  console.log('📜 Prerendering Legal Page (/legal)...');
  const legalMarkup = renderToStaticMarkup(React.createElement(LegalPage, { onBackToHome: () => {} }));
  const legalHtml = injectMetadataAndContent(
    templateHtml,
    {
      ...LEGAL_HEAD,
      ogType: 'website',
    },
    legalMarkup
  );
  writeHtmlFile(path.join(DIST_DIR, 'legal', 'index.html'), legalHtml);
  urlsForSitemap.push({ loc: `${BASE_URL}${LEGAL_PATH}`, lastmod: LEGAL_UPDATED, changefreq: 'yearly', priority: '0.3' });

  // Pages answers an unknown path under /blog/ with the nearest 404.html and a 404 status.
  console.log('🚫 Prerendering article-not-found page (/blog/404.html)...');
  const notFoundMarkup = renderToStaticMarkup(React.createElement(BlogPostNotFound, { onBackToBlog: () => {} }));
  writeHtmlFile(
    path.join(DIST_DIR, 'blog', '404.html'),
    injectMetadataAndContent(templateHtml, POST_NOT_FOUND_HEAD, notFoundMarkup)
  );

  console.log('🗺️  Generating sitemap.xml...');
  const sitemapContent = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlsForSitemap
  .map(
    url => `  <url>
    <loc>${url.loc}</loc>
    <lastmod>${url.lastmod}</lastmod>
    <changefreq>${url.changefreq}</changefreq>
    <priority>${url.priority}</priority>
  </url>`
  )
  .join('\n')}
</urlset>`;

  writeHtmlFile(path.join(DIST_DIR, 'sitemap.xml'), sitemapContent);
  writeHtmlFile(path.join(ROOT_DIR, 'public', 'sitemap.xml'), sitemapContent);

  console.log('🤖 Generating robots.txt...');
  const robotsContent = `# Float Desktop Scratchpad Robots Configuration
User-agent: *
Allow: /

# Canonical XML Sitemap
Sitemap: ${BASE_URL}/sitemap.xml
`;

  writeHtmlFile(path.join(DIST_DIR, 'robots.txt'), robotsContent);
  writeHtmlFile(path.join(ROOT_DIR, 'public', 'robots.txt'), robotsContent);

  console.log(`✅ Prerender complete! Generated:`);
  console.log(`   - dist/index.html (Landing page with rich markup)`);
  console.log(`   - dist/blog/index.html (Blog index)`);
  BLOG_POSTS.forEach(p => {
    console.log(`   - dist/blog/${p.slug}/index.html`);
  });
  console.log(`   - dist/blog/404.html`);
  console.log(`   - dist/sitemap.xml (${urlsForSitemap.length} indexed URLs)`);
  console.log(`   - dist/robots.txt`);
}

runPrerender().catch(err => {
  console.error('❌ Prerender script failed:', err);
  process.exit(1);
});
