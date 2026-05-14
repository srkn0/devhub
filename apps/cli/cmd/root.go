package cmd

import (
	"fmt"
	"os"

	"github.com/spf13/cobra"
)

var rootCmd = &cobra.Command{
	Use:   "devhub",
	Short: "devhub — Kubernetes developer self-service platform",
}

func Execute() {
	rootCmd.AddCommand(authCmd, envCmd, appCmd, workspaceCmd)
	if err := rootCmd.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
