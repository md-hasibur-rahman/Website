import type { Request } from 'express';

export function buildOpenApiSpec(req: Request) {
  const serverUrl = (process.env['APP_URL'] || `${req.protocol}://${req.get('host')}`).replace(
    /\/+$/,
    '',
  );

  return {
    openapi: '3.1.0',
    info: {
      title: 'FileForge Universal API',
      version: '1.0.0',
      description:
        'Private, API-first REST specification shared across the FileForge web client and future Android, Windows, macOS, and iOS applications.',
    },
    servers: [{ url: `${serverUrl}/api/v1`, description: 'Active FileForge API Server' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Firebase JWT or FileForge API Token (ff_...)',
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/files': {
        get: {
          summary: 'List files with filtering, search, sorting, and pagination',
          parameters: [
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'albumId', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest', 'name', 'size'] } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 48 } },
          ],
          responses: { '200': { description: 'Paginated file catalog' } },
        },
      },
      '/files/upload': {
        post: {
          summary: 'Upload a file with automatic MIME/signature detection and preview extraction',
          requestBody: {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    file: { type: 'string', format: 'binary' },
                    thumbnail: { type: 'string', format: 'binary' },
                    providerId: { type: 'string' },
                    albumId: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Uploaded and cataloged file record' } },
        },
      },
      '/files/upload/init': {
        post: {
          summary: 'Initialize a chunked upload session for large files',
          responses: { '201': { description: 'Chunk session metadata' } },
        },
      },
      '/files/upload/{sessionId}/chunk': {
        post: {
          summary: 'Upload a single numbered chunk',
          responses: { '200': { description: 'Chunk received' } },
        },
      },
      '/files/{id}': {
        get: { summary: 'Get file details, metadata, preview info, and storage locations' },
        patch: { summary: 'Rename, move album, or update file properties' },
        delete: { summary: 'Delete file record and remove storage object when supported' },
      },
      '/files/{id}/preview': {
        post: { summary: 'Re-run Universal Preview Engine extraction for a file' },
      },
      '/files/{id}/metadata': {
        get: { summary: 'Retrieve extracted technical metadata (EXIF, PDF, ZIP, APK)' },
      },
      '/albums': {
        get: { summary: 'List albums and folders' },
        post: { summary: 'Create album or folder' },
      },
      '/albums/{id}': {
        patch: { summary: 'Rename or update album' },
        delete: { summary: 'Delete album (files remain safely in gallery)' },
      },
      '/links': {
        get: { summary: 'List all custom download, preview, and embed links' },
        post: { summary: 'Create a custom download URL with optional slug, password, expiration, and limit' },
      },
      '/links/{id}': {
        patch: { summary: 'Revoke, regenerate slug, or update link settings' },
        delete: { summary: 'Delete link record' },
      },
      '/storage/providers': {
        get: { summary: 'Get live status of all storage provider adapters' },
      },
      '/storage/connect': {
        post: { summary: 'Connect and encrypt credentials for a storage provider' },
      },
      '/storage/{id}': {
        delete: { summary: 'Disconnect provider and remove stored secret' },
      },
      '/upload-jobs': {
        get: { summary: 'List recent upload jobs and progress' },
      },
      '/apps': {
        get: { summary: 'List registered external client apps and API tokens' },
        post: { summary: 'Register an external client application' },
      },
      '/apps/{id}/tokens': {
        post: { summary: 'Mint a scoped API token (returned once in plaintext)' },
      },
      '/tokens/{id}': {
        delete: { summary: 'Revoke an API token immediately' },
      },
      '/settings': {
        get: { summary: 'Fetch owner workspace settings and Smart Telegram Router policy' },
        patch: { summary: 'Update workspace preferences and routing policy' },
      },
      '/audit-logs': {
        get: { summary: 'Fetch owner security and activity audit logs' },
      },
    },
  };
}
