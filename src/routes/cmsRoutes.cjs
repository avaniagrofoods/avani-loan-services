'use strict';

const express = require('express');
const router = express.Router();
const { requirePortalAuth, requirePermission } = require('../middleware/portalAuthMiddleware.cjs');
const db = require('../models/portalDatabase.cjs');

const TABLE = 'portal_templates';

function validatePagePayload(body = {}) {
  const title = String(body.title || '').trim();
  const content = String(body.content || '').trim();
  if (!title || title.length < 2) return 'Page title is required (min 2 chars).';
  if (!content || content.length < 10) return 'Page content is required (min 10 chars).';
  return null;
}

// Public: Get published page by slug
router.get('/pages/:slug', (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const page = db.findOne(TABLE, (p) => p.cms_type === 'page' && p.slug === slug);
  if (!page || page.status !== 'published') {
    return res.status(404).json({ success: false, message: 'Published page not found.' });
  }
  return res.json({ success: true, page });
});

// Public: List published blog posts
router.get('/blog', (req, res) => {
  const posts = db.find(TABLE, (p) => p.cms_type === 'blog' && p.status === 'published');
  return res.json({ success: true, posts });
});

// Public: Get published blog post by slug
router.get('/blog/:slug', (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const post = db.findOne(TABLE, (p) => p.cms_type === 'blog' && p.slug === slug);
  if (!post || post.status !== 'published') {
    return res.status(404).json({ success: false, message: 'Published blog post not found.' });
  }
  return res.json({ success: true, post });
});

// Admin: List all pages (including drafts)
router.get('/admin/pages', requirePortalAuth, requirePermission('crm:read'), (req, res) => {
  return res.json({ success: true, pages: db.find(TABLE, (p) => p.cms_type === 'page') });
});

// Admin: Save/update page draft
router.put('/admin/pages/:slug', requirePortalAuth, requirePermission('crm:write'), (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const err = validatePagePayload(req.body);
  if (err) return res.status(400).json({ success: false, message: err });

  const id = `CMS_PAGE_${slug}`;
  const existing = db.findOne(TABLE, (p) => p.template_id === id);
  const now = new Date().toISOString();
  const updatedBy = (req.portalUser && req.portalUser.username) || 'admin';

  const saved = db.upsert(TABLE, 'template_id', {
    template_id: id,
    cms_type: 'page',
    slug,
    status: existing ? existing.status : 'draft',
    previousPublished: existing ? existing.previousPublished : null,
    title: String(req.body.title).trim(),
    content: String(req.body.content).trim(),
    seoTitle: String(req.body.seoTitle || req.body.title).trim(),
    seoDescription: String(req.body.seoDescription || '').trim(),
    updatedAt: now,
    updatedBy,
  });
  return res.json({ success: true, page: saved });
});

// Admin: Publish page
router.post('/admin/pages/:slug/publish', requirePortalAuth, requirePermission('crm:write'), (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const id = `CMS_PAGE_${slug}`;
  const page = db.findOne(TABLE, (p) => p.template_id === id);
  if (!page) return res.status(404).json({ success: false, message: 'Page draft not found.' });
  const err = validatePagePayload(page);
  if (err) return res.status(400).json({ success: false, message: err });

  const published = db.upsert(TABLE, 'template_id', {
    template_id: id,
    previousPublished: page.status === 'published' ? { title: page.title, content: page.content } : page.previousPublished,
    status: 'published',
    publishedAt: new Date().toISOString(),
  });
  return res.json({ success: true, page: published });
});

// Admin: Unpublish page
router.post('/admin/pages/:slug/unpublish', requirePortalAuth, requirePermission('crm:write'), (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const id = `CMS_PAGE_${slug}`;
  const page = db.findOne(TABLE, (p) => p.template_id === id);
  if (!page) return res.status(404).json({ success: false, message: 'Page not found.' });

  const unpublished = db.upsert(TABLE, 'template_id', {
    template_id: id,
    status: 'draft',
    unpublishedAt: new Date().toISOString(),
  });
  return res.json({ success: true, page: unpublished });
});

// Admin: List all blog posts
router.get('/admin/blog', requirePortalAuth, requirePermission('crm:read'), (req, res) => {
  return res.json({ success: true, posts: db.find(TABLE, (p) => p.cms_type === 'blog') });
});

// Admin: Create blog post
router.post('/admin/blog', requirePortalAuth, requirePermission('crm:write'), (req, res) => {
  const slug = String(req.body.slug || '').trim().toLowerCase();
  const title = String(req.body.title || '').trim();
  const content = String(req.body.content || '').trim();
  if (!slug || !title || !content) {
    return res.status(400).json({ success: false, message: 'slug, title, and content are required.' });
  }
  const id = `CMS_BLOG_${slug}`;
  if (db.findOne(TABLE, (p) => p.template_id === id)) {
    return res.status(409).json({ success: false, message: 'Blog post with this slug already exists.' });
  }
  const post = db.upsert(TABLE, 'template_id', {
    template_id: id,
    cms_type: 'blog',
    slug,
    title,
    summary: String(req.body.summary || '').trim(),
    content,
    seoTitle: String(req.body.seoTitle || title).trim(),
    seoDescription: String(req.body.seoDescription || '').trim(),
    status: req.body.status === 'published' ? 'published' : 'draft',
    publishedAt: req.body.status === 'published' ? new Date().toISOString() : null,
  });
  return res.status(201).json({ success: true, post });
});

module.exports = router;
