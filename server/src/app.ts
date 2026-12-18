import './lib/zodArabic';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { ok } from './lib/http';
import { prisma } from './lib/prisma';
import { attachSession } from './middleware/auth';
import { originGuard } from './middleware/csrf';
import { requireStore } from './lib/features';
import { errorHandler, notFoundHandler } from './middleware/error';
import { limitApiTraffic } from './middleware/rateLimit';
import { adminRouter } from './routes/admin';
import { authRouter } from './routes/auth';
import { accountRouter } from './routes/customer/account';
import { bookingsRouter } from './routes/public/bookings';
import { filesRouter } from './routes/public/files';
import { customerServiceRequestsRouter } from './routes/customer/serviceRequests';
import { customerPropertiesRouter } from './routes/customer/properties';
import { customerProjectsRouter } from './routes/customer/projects';
import { customerCareRouter } from './routes/customer/care';
import { publicCareRouter } from './routes/public/care';
import { verifyRouter } from './routes/public/verify';
import { siteServicesRouter } from './routes/public/siteServices';
import { corporateRouter } from './routes/public/corporate';
import { emailRouter } from './routes/public/email';
import { siteRouter } from './routes/public/site';
import { storeRouter } from './routes/public/store';
import { vendorRouter } from './routes/vendor';
import { driverRouter } from './routes/driver';
import { notificationsRouter } from './routes/notifications';
import { trackRouter } from './routes/public/track';
import { LOCAL_UPLOAD_DIR } from './services/upload.service';
import { marketRouter } from './routes/market';
import { shareProduct } from './routes/public/share';
import { sitemap } from './routes/public/sitemap';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    }),
  );
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || env.clientOrigins.includes(origin.replace(/\/$/, ''))) return cb(null, true);
        cb(null, false);
      },
      credentials: true,
    }),
  );
  app.use(compression({ filter: (req, res) => req.path.endsWith('/events') ? false : compression.filter(req, res) }));
  app.use(cookieParser());
  app.use(express.json({ limit: '200kb' }));
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));

  // الملفات المحلية (التطوير فقط — في الإنتاج Cloudinary)
  if (!env.cloudinaryEnabled) {
    app.use('/uploads', express.static(LOCAL_UPLOAD_DIR, { maxAge: '7d', index: false }));
  }

  // خريطة الموقع لمحركات البحث (تُمرَّر من الدومين الأساسي /sitemap.xml)
  app.get('/sitemap.xml', (req, res, next) => sitemap(req, res).catch(next));
  app.get('/sitemap-products.xml', (req, res, next) => sitemap(req, res, { includePages: false }).catch(next));
  // رابط ترويج المنتج بصورته (يُمرَّر من الدومين الأساسي /p/:slug)
  app.get('/share/p/:slug', (req, res, next) => shareProduct(req, res).catch(next));

  app.get('/health', async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    ok(res, { status: 'up', time: new Date().toISOString() });
  });

  const api = express.Router();
  api.use(limitApiTraffic);
  api.use(originGuard);
  api.use(attachSession);
  api.use('/site', siteRouter);
  api.use('/files', filesRouter);
  api.use('/bookings', bookingsRouter);
  api.use('/store', requireStore, storeRouter);
  api.use('/corporate', corporateRouter);
  api.use('/email', emailRouter);
  api.use('/auth', authRouter);
  api.use('/site-services', siteServicesRouter);
  api.use('/account/service-requests', customerServiceRequestsRouter);
  api.use('/account/properties', customerPropertiesRouter);
  api.use('/account/projects', customerProjectsRouter);
  api.use('/account/care', customerCareRouter);
  api.use('/care', publicCareRouter);
  api.use('/account', accountRouter);
  api.use('/admin', adminRouter);
  api.use('/vendor', requireStore, vendorRouter);
  api.use('/driver', requireStore, driverRouter);
  api.use('/notifications', notificationsRouter);
  api.use('/track', trackRouter);
  api.use('/verify', verifyRouter);
  api.use('/market', requireStore, marketRouter);
  app.use('/api/v1', api);
  // نفس المسارات بدون رقم الإصدار: /api/auth/me و /api/admin/...
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
