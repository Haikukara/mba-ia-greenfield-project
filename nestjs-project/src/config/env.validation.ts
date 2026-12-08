import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  REDIS_HOST: Joi.string().default('redis'),
  REDIS_PORT: Joi.number().port().default(6379),
  STORAGE_ENDPOINT: Joi.string().uri().required(),
  STORAGE_PUBLIC_ENDPOINT: Joi.string().uri().required(),
  STORAGE_REGION: Joi.string().default('us-east-1'),
  STORAGE_BUCKET: Joi.string().required(),
  STORAGE_ACCESS_KEY: Joi.string().required(),
  STORAGE_SECRET_KEY: Joi.string().required(),
  STORAGE_CORS_ORIGINS: Joi.string().allow('').default(''),
  VIDEO_MAX_SIZE_BYTES: Joi.number().integer().positive().default(10737418880),
  VIDEO_PART_SIZE_BYTES: Joi.number()
    .integer()
    .min(5242880)
    .max(5368709120)
    .default(67108864),
  UPLOAD_URL_TTL_SECONDS: Joi.number().integer().positive().default(21600),
  STREAM_URL_TTL_SECONDS: Joi.number().integer().positive().default(3600),
  VIDEO_PROCESSING_ATTEMPTS: Joi.number().integer().positive().default(3),
  VIDEO_PROCESSING_BACKOFF_MS: Joi.number().integer().positive().default(5000),
  VIDEO_STUCK_AFTER_MINUTES: Joi.number().integer().positive().default(30),
  VIDEO_MAX_REPROCESS: Joi.number().integer().min(0).default(3),
  VIDEO_DRAFT_ABANDON_AFTER_HOURS: Joi.number()
    .integer()
    .positive()
    .default(24),
  MAINTENANCE_INTERVAL_MS: Joi.number().integer().positive().default(300000),
  THUMBNAIL_MAX_SECOND: Joi.number().positive().default(5),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
});
