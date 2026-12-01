'use strict';

let mockRedisClient;
let mockRedisResult = 1;

jest.mock('ioredis', () => jest.fn(() => mockRedisClient));

const createPerUserRateLimiter = require('../src/middleware/rateLimitPerUser');

function makeResponse() {
  const res = {
    headers: {},
    set: jest.fn(function set(name, value) {
      this.headers[name] = value;
      return this;
    }),
    status: jest.fn(function status(code) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function json(body) {
      this.body = body;
      return this;
    }),
  };
  return res;
}

describe('per-user sliding-window rate limiting', () => {
  beforeEach(() => {
    delete process.env.REDIS_URL;
    mockRedisResult = 1;
    mockRedisClient = {
      on: jest.fn(),
      eval: jest.fn(() => Promise.resolve(mockRedisResult)),
    };
    require('ioredis').mockImplementation(() => mockRedisClient);
    createPerUserRateLimiter._reset();
  });

  afterAll(() => {
    createPerUserRateLimiter._reset();
  });

  it('uses the shared Redis key and script when Redis is configured', async () => {
    process.env.REDIS_URL = 'redis://rate-limit-test';
    const req = { user: { id: 12 }, baseUrl: '/api/orders', path: '/' };
    const res = makeResponse();
    const next = jest.fn();

    await createPerUserRateLimiter(5, 60_000)(req, res, next);

    expect(mockRedisClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('ZCARD', key)"),
      1,
      'ratelimit:user:12:/api/orders/',
      expect.any(String),
      expect.any(String),
      '5',
      '60',
      expect.any(String),
    );
    expect(res.headers['X-RateLimit-Limit']).toBe('5');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('rejects requests when Redis reports the shared limit is exhausted', async () => {
    process.env.REDIS_URL = 'redis://rate-limit-test';
    mockRedisClient.eval.mockResolvedValueOnce(-1);
    const req = { user: { id: 12 }, baseUrl: '/api/orders', path: '/' };
    const res = makeResponse();
    const next = jest.fn();

    await createPerUserRateLimiter(1, 60_000)(req, res, next);

    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('rate_limit_exceeded');
    expect(res.headers['Retry-After']).toBe('60');
    expect(next).not.toHaveBeenCalled();
  });

  it('falls back to the in-memory limiter if Redis fails', async () => {
    process.env.REDIS_URL = 'redis://rate-limit-test';
    mockRedisClient.eval.mockRejectedValueOnce(new Error('Redis unavailable'));
    const req = { user: { id: 12 }, baseUrl: '/api/orders', path: '/' };
    const first = makeResponse();
    const firstNext = jest.fn();
    const second = makeResponse();
    const secondNext = jest.fn();

    await createPerUserRateLimiter(1, 60_000)(req, first, firstNext);
    await createPerUserRateLimiter(1, 60_000)(req, second, secondNext);

    expect(firstNext).toHaveBeenCalledTimes(1);
    expect(second.statusCode).toBe(429);
    expect(secondNext).not.toHaveBeenCalled();
  });

  it('requires authentication before checking a user-scoped limit', async () => {
    const res = makeResponse();
    const next = jest.fn();

    await createPerUserRateLimiter(5, 60_000)({ baseUrl: '/api/orders', path: '/' }, res, next);

    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('missing_token');
    expect(next).not.toHaveBeenCalled();
  });
});
