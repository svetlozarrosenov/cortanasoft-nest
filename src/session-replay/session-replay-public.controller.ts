import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionReplayService } from './session-replay.service';

// Same limit as the recording service: one chunk of a recording.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const PASSED_ON = ['content-type', 'origin', 'referer', 'user-agent'];

/**
 * What the public site and its visitors' browsers call. Browsers talk only
 * to this site; recordings are passed on to the recording service from here,
 * so its secret never reaches a browser. No authentication.
 */
@Controller('public/session-replay')
export class SessionReplayPublicController {
  constructor(private service: SessionReplayService) {}

  /** The site key the public site loads the recorder with, or null. */
  @Get('config')
  async config() {
    const config = await this.service.resolve();
    return { siteKey: config?.siteKey ?? null };
  }

  @Get('recorder.js')
  async recorder(@Res() res: Response) {
    const script = await this.service.recorderScript();
    if (!script) {
      res.status(404).end();
      return;
    }
    res
      .status(200)
      .set({
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      })
      .send(script);
  }

  @Post('ingest')
  async ingest(@Req() req: Request, @Res() res: Response) {
    // Only anonymous visitors are recorded, by the same rule as the Meta
    // Pixel: not signed-in people, not a browser marked with ?notrack=1.
    // 403 tells the recorder to stop.
    if (req.cookies?.['access_token'] || req.cookies?.['cs_notrack']) {
      res.status(403).end();
      return;
    }

    const body = await readBody(req);
    if (!body) {
      res.status(413).end();
      return;
    }

    const headers: Record<string, string | undefined> = {};
    for (const name of PASSED_ON) headers[name] = req.get(name);

    const search = req.originalUrl.includes('?')
      ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
      : '';
    const status = await this.service.forward({
      body,
      search,
      visitorIp: req.ip ?? '',
      headers,
    });
    res.status(status).end();
  }
}

// The recorder sends text/plain (often gzipped), which the JSON body parser
// leaves alone, so the body is read from the request itself. Returns null
// when it is larger than one chunk may be.
async function readBody(req: Request): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}
