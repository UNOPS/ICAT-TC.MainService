import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { jwtConstants } from '../constants';;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_VERIFICATION_TOKEN_SECRET,
    });
  }

  async validate(payload: any) {
    // AuthService signs invite links with the same secret but with only an email: they are not a login.
    if (!payload?.sub) {
      throw new UnauthorizedException();
    }
    return { user: payload, username: payload.usr };
  }
}
