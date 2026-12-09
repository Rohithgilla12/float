import React, { useState, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { LandingPage } from './components/LandingPage';
import { BlogIndex } from './components/BlogIndex';
import { BlogPostNotFound, BlogPostView } from './components/BlogPostView';
import { LegalPage } from './components/LegalPage';
import {
  BLOG_HEAD,
  BLOG_PATH,
  BLOG_POSTS,
  HOME_HEAD,
  LEGAL_HEAD,
  POST_NOT_FOUND_HEAD,
  PageHead,
  postHead,
  postPath,
} from './data/blogPosts';
import { loadAnalytics } from './utils/analytics';
import './fonts.css';
import './index.css';

type Route = 'home' | 'blog' | 'post' | 'legal';

const findPost = (slug: string) => BLOG_POSTS.find(p => p.slug === slug);

function headFor(route: Route, slug: string): PageHead {
  if (route === 'blog') return BLOG_HEAD;
  if (route === 'legal') return LEGAL_HEAD;
  if (route === 'post') {
    const post = findPost(slug);
    return post ? postHead(post) : POST_NOT_FOUND_HEAD;
  }
  return HOME_HEAD;
}

function setHeadTag(selector: string, create: () => HTMLElement, attr: string, value: string | null) {
  const el = document.head.querySelector(selector);
  if (value === null) {
    el?.remove();
    return;
  }
  (el ?? document.head.appendChild(create())).setAttribute(attr, value);
}

const createMeta = (name: string) => () => Object.assign(document.createElement('meta'), { name });

function applyHead(head: PageHead) {
  document.title = head.title;
  setHeadTag('meta[name="description"]', createMeta('description'), 'content', head.description);
  setHeadTag('meta[name="robots"]', createMeta('robots'), 'content', 'noindex' in head ? 'noindex' : null);
  setHeadTag(
    'link[rel="canonical"]',
    () => Object.assign(document.createElement('link'), { rel: 'canonical' }),
    'href',
    'canonical' in head ? head.canonical : null
  );
}

const followLink = (navigate: () => void) => (e: React.MouseEvent) => {
  if (!e.metaKey && !e.ctrlKey && e.button === 0) {
    e.preventDefault();
    navigate();
  }
};

const getInitialRouteState = () => {
  if (typeof window === 'undefined') {
    return { route: 'home' as const, slug: '', fullscreen: false };
  }
  const pathname = window.location.pathname;
  const search = new URLSearchParams(window.location.search);

  if (search.get('app') === 'true') {
    return { route: 'home' as const, slug: '', fullscreen: true };
  }

  if (pathname.startsWith('/blog/')) {
    const slug = pathname.replace('/blog/', '').replace(/\/$/, '');
    if (slug) {
      return { route: 'post' as const, slug, fullscreen: false };
    }
  }

  if (pathname === '/legal' || pathname === '/legal/') {
    return { route: 'legal' as const, slug: '', fullscreen: false };
  }

  if (pathname === '/blog' || pathname === '/blog/' || search.get('blog') === 'true') {
    const slugParam = search.get('post');
    if (slugParam) {
      return { route: 'post' as const, slug: slugParam, fullscreen: false };
    }
    return { route: 'blog' as const, slug: '', fullscreen: false };
  }

  return { route: 'home' as const, slug: '', fullscreen: false };
};

const Root: React.FC = () => {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  const initial = getInitialRouteState();
  const [fullscreenApp, setFullscreenApp] = useState(initial.fullscreen);
  const [currentRoute, setCurrentRoute] = useState<Route>(initial.route);
  const [activeSlug, setActiveSlug] = useState<string>(initial.slug);

  const syncRouteFromUrl = () => {
    const state = getInitialRouteState();
    setFullscreenApp(state.fullscreen);
    setCurrentRoute(state.route);
    setActiveSlug(state.slug);
  };

  useEffect(() => {
    syncRouteFromUrl();
    window.addEventListener('popstate', syncRouteFromUrl);
    return () => window.removeEventListener('popstate', syncRouteFromUrl);
  }, []);

  useEffect(() => {
    if (!isTauri) applyHead(headFor(currentRoute, activeSlug));
  }, [isTauri, currentRoute, activeSlug]);

  // Inside Tauri Desktop Window, ALWAYS render the native floating App
  if (isTauri) {
    document.documentElement.classList.add('overflow-hidden', 'desktop-app');
    document.body.classList.add('overflow-hidden', 'bg-transparent', 'select-none');
    return <App />;
  }

  // On Web: ensure body is scrollable
  document.documentElement.classList.remove('overflow-hidden');
  document.body.classList.remove('overflow-hidden', 'bg-transparent', 'select-none');

  const navigateToHome = () => {
    window.history.pushState({}, '', '/');
    setCurrentRoute('home');
    setFullscreenApp(false);
  };

  const navigateToBlog = () => {
    window.history.pushState({}, '', BLOG_PATH);
    setCurrentRoute('blog');
  };

  const navigateToPost = (slug: string) => {
    window.history.pushState({}, '', postPath(slug));
    setActiveSlug(slug);
    setCurrentRoute('post');
  };

  // The back link gets its own strip so it never sits over the app's header buttons.
  if (fullscreenApp) {
    return (
      <div className="w-screen h-screen flex flex-col bg-[#0C0D0E]">
        <nav className="h-9 shrink-0 flex items-center px-3">
          <a
            href="/"
            onClick={followLink(navigateToHome)}
            className="inline-flex items-center gap-1.5 text-xs font-mono text-white/60 hover:text-white transition-colors"
          >
            <span aria-hidden>&larr;</span>
            <span>Back to the site</span>
          </a>
        </nav>
        <div className="flex-1 min-h-0">
          <App />
        </div>
      </div>
    );
  }

  if (currentRoute === 'legal') {
    return <LegalPage onBackToHome={navigateToHome} />;
  }

  // Blog Post View
  if (currentRoute === 'post') {
    const post = findPost(activeSlug);
    if (!post) return <BlogPostNotFound onBackToBlog={navigateToBlog} />;
    return (
      <BlogPostView
        post={post}
        onBackToBlog={navigateToBlog}
        onBackToHome={navigateToHome}
      />
    );
  }

  // Blog Listing View
  if (currentRoute === 'blog') {
    return (
      <BlogIndex
        onSelectPost={navigateToPost}
        onBackToLanding={navigateToHome}
      />
    );
  }

  // Landing Page
  return (
    <LandingPage
      onOpenAppFullscreen={() => setFullscreenApp(true)}
      onOpenBlog={navigateToBlog}
      onSelectBlogPost={navigateToPost}
    />
  );
};

loadAnalytics();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
