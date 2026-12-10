// Posts from two sources: Markdown files in src/content/posts (built into the
// site, no WordPress needed) and the WordPress REST API. If WordPress is down,
// the Markdown posts still build and deploy.
import { marked } from 'marked';
import {
  getPosts as getWPPosts,
  getPostBySlug as getWPPostBySlug,
  getAllPostSlugs as getWPSlugs,
  type WPPost,
} from './wordpress';

export type Post = WPPost & { source?: 'markdown' };

const files = import.meta.glob('../content/posts/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

function parseFrontmatter(raw: string): { data: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: raw };
  const data: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (/^".*"$/.test(value)) value = value.slice(1, -1).replace(/\\"/g, '"');
    data[m[1]] = value;
  }
  return { data, body: match[2] };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const slugify = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const markdownPosts: Post[] = Object.entries(files)
  .map(([path, raw], index) => {
    const { data, body } = parseFrontmatter(raw);
    const slug = data.slug || path.split('/').pop()!.replace(/\.md$/, '');
    const category = data.category || 'Lessons Learned';
    const date = data.date ? `${data.date}T00:00:00` : new Date().toISOString();
    return {
      id: -(index + 1),
      slug,
      title: { rendered: escapeHtml(data.title || slug) },
      content: { rendered: marked.parse(body, { async: false }) as string },
      excerpt: { rendered: escapeHtml(data.excerpt || '') },
      date,
      modified: date,
      featured_media: 0,
      categories: [],
      tags: [],
      author: 0,
      _embedded: {
        author: [{ id: 0, name: 'Paul', avatar_urls: {} }],
        'wp:term': [[{ id: 0, name: category, slug: slugify(category), taxonomy: 'category' }]],
      },
      source: 'markdown' as const,
    };
  })
  .filter((post) => post.slug && !post.slug.startsWith('_'));

const byDateDesc = (a: Post, b: Post) => new Date(b.date).getTime() - new Date(a.date).getTime();

/** Latest posts from both sources. `error` is set only when WordPress failed. */
export async function getAllPosts(limit: number): Promise<{ posts: Post[]; error: string | null }> {
  let wpPosts: Post[] = [];
  let error: string | null = null;
  try {
    wpPosts = await getWPPosts({ perPage: limit });
  } catch (e) {
    error = e instanceof Error ? e.message : 'Failed to fetch posts';
    console.warn('WordPress unavailable, using Markdown posts only:', error);
  }
  const markdownSlugs = new Set(markdownPosts.map((p) => p.slug));
  const merged = [...markdownPosts, ...wpPosts.filter((p) => !markdownSlugs.has(p.slug))];
  return { posts: merged.sort(byDateDesc).slice(0, limit), error };
}

export async function getPostBySlug(slug: string): Promise<Post | null> {
  const local = markdownPosts.find((p) => p.slug === slug);
  if (local) return local;
  try {
    return await getWPPostBySlug(slug);
  } catch (e) {
    console.warn(`WordPress unavailable for post "${slug}":`, e);
    return null;
  }
}

export async function getAllPostSlugs(): Promise<string[]> {
  const wpSlugs = await getWPSlugs();
  return [...new Set([...markdownPosts.map((p) => p.slug), ...wpSlugs])];
}
