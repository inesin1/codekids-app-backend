import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const API_URL = 'https://api.daily.co/v1';
const TIMEOUT_MS = 5000;

export interface DailyJoinParams {
  roomName: string;
  /** Unix-время в секундах */
  nbf: number;
  exp: number;
  user: { id: string; name: string; isOwner: boolean };
}

@Injectable()
export class DailyService {
  private readonly logger = new Logger(DailyService.name);
  private readonly apiKey?: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('DAILY_API_KEY');
  }

  /** Готовит приватную комнату и выдаёт личный токен для входа в неё. */
  async join({ roomName, nbf, exp, user }: DailyJoinParams) {
    if (!this.apiKey) {
      throw new ServiceUnavailableException('Video lessons are not configured');
    }

    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const room = {
      privacy: 'private',
      properties: {
        nbf,
        exp,
        eject_at_room_exp: true,
        lang: 'ru',
        enable_chat: true,
        enable_screenshare: true,
        enable_prejoin_ui: false,
      },
    };
    const updateRoom = () => this.post(`/rooms/${roomName}`, room, signal);

    let response = await updateRoom();
    if (response.status === 404) {
      response = await this.post('/rooms', { name: roomName, ...room }, signal);
      // Второй участник мог создать комнату между этими запросами
      if (response.status === 400) response = await updateRoom();
    }
    const { url } = await this.read<{ url: string }>(response, 'room');

    const { token } = await this.read<{ token: string }>(
      await this.post(
        '/meeting-tokens',
        {
          properties: {
            room_name: roomName,
            user_id: user.id,
            user_name: user.name,
            is_owner: user.isOwner,
            nbf,
            exp,
          },
        },
        signal,
      ),
      'token',
    );
    return { url, token };
  }

  private async post(path: string, body: object, signal: AbortSignal) {
    try {
      return await fetch(`${API_URL}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      throw this.unavailable('no response');
    }
  }

  private async read<T>(response: Response, step: 'room' | 'token') {
    if (!response.ok) {
      throw this.unavailable(`${step}: HTTP ${response.status}`);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw this.unavailable(`${step}: unreadable response`);
    }
  }

  private unavailable(reason: string) {
    this.logger.error(`Daily request failed, ${reason}`);
    return new BadGatewayException('Video service is unavailable');
  }
}
