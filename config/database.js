module.exports = ({ env }) => {
  const isProduction = env('NODE_ENV') === 'production';

  return {
    connection: {
      client: 'postgres',
      connection: {
        host: env('DATABASE_HOST', '127.0.0.1'),
        port: env.int('DATABASE_PORT', 5432),
        database: env('DATABASE_NAME', 'tarhelahi_db'),
        user: env('DATABASE_USERNAME', 'postgres'),
        password: isProduction ? env('DATABASE_PASSWORD') : env('DATABASE_PASSWORD', '123456'),
        ssl: env.bool('DATABASE_SSL', false),
      },
      pool: {
        min: env.int('DATABASE_POOL_MIN', 1),
        max: env.int('DATABASE_POOL_MAX', 5),
        idleTimeoutMillis: env.int('DATABASE_IDLE_TIMEOUT_MS', 30000),
      },
      debug: false,
    },
  };
};