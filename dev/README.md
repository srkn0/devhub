# Local development URLs

`bootstrap-kind.sh` exposes the local installation over plain HTTP. With the
default `BASE_DOMAIN=apps.127-0-0-1.sslip.io`, the relevant entry points are:

| Purpose | URL |
| --- | --- |
| Dashboard | <http://app.apps.127-0-0-1.sslip.io> |
| Login or create the first account | <http://app.apps.127-0-0-1.sslip.io/login> |
| Environments | <http://app.apps.127-0-0-1.sslip.io/environments> |
| Deploy an app | <http://app.apps.127-0-0-1.sslip.io/app-instances/new> |
| Routed apps and workspaces | `http://<name>-<namespace>.apps.127-0-0-1.sslip.io` |

All URLs are derived from `BASE_DOMAIN`. When it is overridden, the bootstrap
prints the corresponding URLs after a successful installation. The API and
authentication endpoints are proxied through the dashboard and do not require
separate public URLs.
