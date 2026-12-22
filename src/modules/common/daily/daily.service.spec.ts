import { ConfigService } from '@nestjs/config';
import { DailyService } from './daily.service';

const KEY = 'secret-key';
const params = {
  roomName: 'lesson-l1',
  nbf: 1000,
  exp: 5000,
  user: { id: 's1', name: 'Миша', isOwner: false },
};

const reply = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status });
const room = () => reply(200, { url: 'https://school.daily.co/lesson-l1' });
const token = () => reply(200, { token: 'user-token' });

describe('DailyService', () => {
  let request: jest.SpyInstance;

  const create = (key?: string) =>
    new DailyService({ get: () => key } as unknown as ConfigService);
  const calls = () =>
    (request.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
      path: url.replace('https://api.daily.co/v1', ''),
      body: JSON.parse(init.body as string) as unknown,
      authorization: new Headers(init.headers).get('authorization'),
    }));

  beforeEach(() => {
    request = jest.spyOn(global, 'fetch');
  });
  afterEach(() => request.mockRestore());

  it('refreshes the room period and issues a token for this room only', async () => {
    request.mockResolvedValueOnce(room()).mockResolvedValueOnce(token());

    await expect(create(KEY).join(params)).resolves.toEqual({
      url: 'https://school.daily.co/lesson-l1',
      token: 'user-token',
    });
    expect(calls()).toEqual([
      {
        path: '/rooms/lesson-l1',
        authorization: `Bearer ${KEY}`,
        body: {
          privacy: 'private',
          properties: {
            nbf: 1000,
            exp: 5000,
            eject_at_room_exp: true,
            lang: 'ru',
            enable_chat: true,
            enable_screenshare: true,
            enable_prejoin_ui: false,
          },
        },
      },
      {
        path: '/meeting-tokens',
        authorization: `Bearer ${KEY}`,
        body: {
          properties: {
            room_name: 'lesson-l1',
            user_id: 's1',
            user_name: 'Миша',
            is_owner: false,
            nbf: 1000,
            exp: 5000,
          },
        },
      },
    ]);
  });

  it('creates the room when it does not exist yet', async () => {
    request
      .mockResolvedValueOnce(reply(404, { error: 'not-found' }))
      .mockResolvedValueOnce(room())
      .mockResolvedValueOnce(token());

    await expect(create(KEY).join(params)).resolves.toMatchObject({
      token: 'user-token',
    });
    expect(calls()[1]).toMatchObject({
      path: '/rooms',
      body: { name: 'lesson-l1', privacy: 'private' },
    });
  });

  it('joins the room created by the other participant at the same moment', async () => {
    request
      .mockResolvedValueOnce(reply(404, { error: 'not-found' }))
      .mockResolvedValueOnce(
        reply(400, { info: 'a room named lesson-l1 already exists' }),
      )
      .mockResolvedValueOnce(room())
      .mockResolvedValueOnce(token());

    await expect(create(KEY).join(params)).resolves.toMatchObject({
      url: 'https://school.daily.co/lesson-l1',
    });
    expect(calls().map(({ path }) => path)).toEqual([
      '/rooms/lesson-l1',
      '/rooms',
      '/rooms/lesson-l1',
      '/meeting-tokens',
    ]);
  });

  it.each([
    ['a Daily error', () => Promise.resolve(reply(500, { info: KEY }))],
    ['a network failure or timeout', () => Promise.reject(new Error(KEY))],
  ])('answers 502 without leaking details on %s', async (_, response) => {
    request.mockImplementation(response);

    const error: unknown = await create(KEY)
      .join(params)
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 502 });
    expect(JSON.stringify(error) + String(error)).not.toContain(KEY);
  });

  it('gives all requests one shared deadline', async () => {
    request.mockResolvedValueOnce(room()).mockResolvedValueOnce(token());
    await create(KEY).join(params);

    const signals = (request.mock.calls as [string, RequestInit][]).map(
      ([, init]) => init.signal,
    );
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).toBe(signals[0]);
  });

  it('answers 503 without a key and does not call Daily', async () => {
    await expect(create().join(params)).rejects.toMatchObject({ status: 503 });
    expect(request).not.toHaveBeenCalled();
  });
});
