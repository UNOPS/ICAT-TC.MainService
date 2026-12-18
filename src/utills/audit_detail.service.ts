import { Injectable } from "@nestjs/common";
import { UsersService } from "src/users/users.service";
import { TokenDetails, TokenReqestType } from "./token_details";
import { HttpService } from "@nestjs/axios";
import { getServiceAuthHeaders } from "src/auth/utils/api-key.util";
import { describeError, logStructured } from "src/shared/structured-log";

/** Bounds how long a hung AuditService can hold a fire-and-forget request open. */
const AUDIT_LOG_TIMEOUT_MS = 10_000;

@Injectable()
export class AuditDetailService {
    public auditlogURL = process.env.AUDIT_URL + '/audit/log'
    public UserTypes =  [
        {name: "Country Admin", code: UserTypesEnum.COUNTRY_ADMIN},
        {name: "Country User", code: UserTypesEnum.COUNTRY_USER},
        {name: "Master Admin", code: UserTypesEnum.MASTER_ADMIN},
        {name: "External", code: UserTypesEnum.EXTERNAL}
    ]

    constructor(
        private readonly usersService: UsersService,
        private tokenDetails: TokenDetails,
        private httpService: HttpService) {
    }

    async getAuditDetails() {
        let [userName] = this.tokenDetails.getDetails([TokenReqestType.username])
        let user = await this.usersService.findByUserName(userName)
        let userType: string

        let type = this.UserTypes.find(o => o.name === user.userType.name)
        if (type) {
            userType = type.code
        } else {
            userType = user.userType.name
        }

        return {
            userName: user.username,
            userType: userType,
            uuId: user.id,
            institutionId: user.institution.id,
            countryId: user.country.id
        }
    }

    /**
     * Sends an audit entry to AuditService, fire-and-forget: the caller's request
     * never waits for it or fails because of it.
     *
     * A failure is only logged. Throwing from the subscriber's error callback would
     * not reach the caller: RxJS rethrows it asynchronously as an uncaught exception,
     * which exits the Node process. The log entry leaves out the Axios config, which
     * carries the service api-key header.
     */
    log(body: any): void {
        this.httpService.post(this.auditlogURL, body, {
            headers: getServiceAuthHeaders(),
            timeout: AUDIT_LOG_TIMEOUT_MS,
        }).subscribe({
            error: (error) => logStructured('ERROR', 'Audit log entry could not be sent to AuditService', {
                component: 'audit-log',
                audit: { description: body?.description, actionStatus: body?.actionStatus },
                error: describeError(error),
            }),
        });
    }
}

export enum UserTypesEnum {
    COUNTRY_ADMIN = "COUNTRY_ADMIN",
    COUNTRY_USER = "COUNTRY_USER",
    MASTER_ADMIN = "MASTER_ADMIN",
    EXTERNAL = "EXTERNAL"
}