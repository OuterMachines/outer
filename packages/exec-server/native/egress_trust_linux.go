package main

const (
	execEgressAnchorPath           = "/usr/local/share/ca-certificates/outer-cell-egress.crt"
	execEgressSystemBundlePath     = "/etc/ssl/certs/ca-certificates.crt"
	execEgressSystemBundleReadOnly = false
)

func prepareEgressServiceAddress(string) error {
	return nil
}
