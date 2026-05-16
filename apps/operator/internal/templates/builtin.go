package templates

import (
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type BuildOpts struct {
	Password string
	Storage  string // override, e.g. "2Gi"; empty means use preset default
}

type PresetMeta struct {
	NeedsPassword  bool
	DefaultStorage string // empty = no PVC
	MainPort       int32
	// ExposeHttpPort, if non-zero, declares the default HTTP port to auto-expose.
	ExposeHttpPort int32
	// ExposeTcpPort, if non-zero, declares the default TCP port to auto-expose.
	ExposeTcpPort int32
}

var Presets = map[string]PresetMeta{
	"postgres":      {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 5432, ExposeTcpPort: 5432},
	"mysql":         {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 3306, ExposeTcpPort: 3306},
	"mongodb":       {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 27017, ExposeTcpPort: 27017},
	"redis":         {NeedsPassword: false, DefaultStorage: "", MainPort: 6379, ExposeTcpPort: 6379},
	"nats":          {NeedsPassword: false, DefaultStorage: "", MainPort: 4222, ExposeHttpPort: 8222},
	"rabbitmq":      {NeedsPassword: true, DefaultStorage: "", MainPort: 5672, ExposeHttpPort: 15672},
	"elasticsearch": {NeedsPassword: false, DefaultStorage: "1Gi", MainPort: 9200, ExposeHttpPort: 9200},
	"minio":         {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 9000, ExposeHttpPort: 9001},
}

// BuildResources returns the K8s objects for the given preset.
// Caller must set controller references before creating them.
func BuildResources(preset, namespace, name string, opts BuildOpts) ([]client.Object, error) {
	meta, ok := Presets[preset]
	if !ok {
		return nil, fmt.Errorf("unknown preset %q", preset)
	}

	storage := opts.Storage
	if storage == "" {
		storage = meta.DefaultStorage
	}

	switch preset {
	case "postgres":
		return buildPostgres(namespace, name, opts.Password, storage), nil
	case "mysql":
		return buildMysql(namespace, name, opts.Password, storage), nil
	case "mongodb":
		return buildMongodb(namespace, name, opts.Password, storage), nil
	case "redis":
		return buildRedis(namespace, name), nil
	case "nats":
		return buildNats(namespace, name), nil
	case "rabbitmq":
		return buildRabbitmq(namespace, name, opts.Password), nil
	case "elasticsearch":
		return buildElasticsearch(namespace, name, storage), nil
	case "minio":
		return buildMinio(namespace, name, opts.Password, storage), nil
	}
	return nil, fmt.Errorf("unknown preset %q", preset)
}

// BuildCredentials returns the Secret object for presets that need a password.
// Returns nil if the preset doesn't need credentials.
func BuildCredentials(preset, namespace, name, password string) *corev1.Secret {
	host := fmt.Sprintf("%s.%s.svc.cluster.local", name, namespace)
	var data map[string][]byte

	switch preset {
	case "postgres":
		data = map[string][]byte{
			"POSTGRES_USER":     []byte("postgres"),
			"POSTGRES_PASSWORD": []byte(password),
			"POSTGRES_DB":       []byte(name),
			"POSTGRES_HOST":     []byte(host),
			"POSTGRES_PORT":     []byte("5432"),
			"DATABASE_URL":      fmt.Appendf(nil, "postgres://postgres:%s@%s:5432/%s", password, host, name),
		}
	case "mysql":
		data = map[string][]byte{
			"MYSQL_ROOT_PASSWORD": []byte(password),
			"MYSQL_HOST":          []byte(host),
			"MYSQL_PORT":          []byte("3306"),
			"DATABASE_URL":        fmt.Appendf(nil, "mysql://root:%s@%s:3306/%s", password, host, name),
		}
	case "mongodb":
		data = map[string][]byte{
			"MONGO_INITDB_ROOT_USERNAME": []byte("admin"),
			"MONGO_INITDB_ROOT_PASSWORD": []byte(password),
			"MONGO_HOST":                 []byte(host),
			"MONGO_PORT":                 []byte("27017"),
			"MONGODB_URL":                fmt.Appendf(nil, "mongodb://admin:%s@%s:27017", password, host),
		}
	case "rabbitmq":
		data = map[string][]byte{
			"RABBITMQ_DEFAULT_USER": []byte("admin"),
			"RABBITMQ_DEFAULT_PASS": []byte(password),
			"RABBITMQ_HOST":         []byte(host),
			"RABBITMQ_PORT":         []byte("5672"),
			"RABBITMQ_URL":          fmt.Appendf(nil, "amqp://admin:%s@%s:5672", password, host),
		}
	case "minio":
		data = map[string][]byte{
			"MINIO_ROOT_USER":     []byte("admin"),
			"MINIO_ROOT_PASSWORD": []byte(password),
			"MINIO_HOST":          []byte(host),
			"MINIO_PORT":          []byte("9000"),
			"MINIO_ENDPOINT":      fmt.Appendf(nil, "http://%s:9000", host),
		}
	default:
		return nil
	}

	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name + "-credentials",
			Namespace: namespace,
		},
		Data: data,
	}
}

func labels(name string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       name,
		"app.kubernetes.io/managed-by": "devhub",
	}
}

func pvc(namespace, name, storage string) *corev1.PersistentVolumeClaim {
	return &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
		Spec: corev1.PersistentVolumeClaimSpec{
			AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
			Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{
					corev1.ResourceStorage: resource.MustParse(storage),
				},
			},
		},
	}
}

func svc(namespace, name string, ports []corev1.ServicePort) *corev1.Service {
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
		Spec: corev1.ServiceSpec{
			Selector: labels(name),
			Ports:    ports,
		},
	}
}

func pvcVolume(name string) corev1.Volume {
	return corev1.Volume{
		Name: name + "-data",
		VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: name},
		},
	}
}

func buildPostgres(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "postgres",
						Image: "postgres:16",
						Env: []corev1.EnvVar{
							{Name: "POSTGRES_PASSWORD", Value: password},
							{Name: "POSTGRES_DB", Value: name},
							{Name: "PGDATA", Value: "/var/lib/postgresql/data/pgdata"},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 5432}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/var/lib/postgresql/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 5432, TargetPort: intstr.FromInt32(5432)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

func buildMysql(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "mysql",
						Image: "mysql:8",
						Env: []corev1.EnvVar{
							{Name: "MYSQL_ROOT_PASSWORD", Value: password},
							{Name: "MYSQL_DATABASE", Value: name},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 3306}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/var/lib/mysql"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 3306, TargetPort: intstr.FromInt32(3306)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

func buildMongodb(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "mongodb",
						Image: "mongo:7",
						Env: []corev1.EnvVar{
							{Name: "MONGO_INITDB_ROOT_USERNAME", Value: "admin"},
							{Name: "MONGO_INITDB_ROOT_PASSWORD", Value: password},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 27017}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/data/db"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 27017, TargetPort: intstr.FromInt32(27017)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

func buildRedis(ns, name string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "redis",
						Image: "redis:7",
						Ports: []corev1.ContainerPort{{ContainerPort: 6379}},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 6379, TargetPort: intstr.FromInt32(6379)}})
	return []client.Object{deploy, service}
}

func buildNats(ns, name string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "nats",
						Image: "nats:2",
						Ports: []corev1.ContainerPort{
							{ContainerPort: 4222},
							{ContainerPort: 8222},
						},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "client", Port: 4222, TargetPort: intstr.FromInt32(4222)},
		{Name: "monitoring", Port: 8222, TargetPort: intstr.FromInt32(8222)},
	})
	return []client.Object{deploy, service}
}

func buildRabbitmq(ns, name, password string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "rabbitmq",
						Image: "rabbitmq:3-management",
						Env: []corev1.EnvVar{
							{Name: "RABBITMQ_DEFAULT_USER", Value: "admin"},
							{Name: "RABBITMQ_DEFAULT_PASS", Value: password},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 5672},
							{ContainerPort: 15672},
						},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "amqp", Port: 5672, TargetPort: intstr.FromInt32(5672)},
		{Name: "management", Port: 15672, TargetPort: intstr.FromInt32(15672)},
	})
	return []client.Object{deploy, service}
}

func buildElasticsearch(ns, name, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "elasticsearch",
						Image: "elasticsearch:8.13.0",
						Env: []corev1.EnvVar{
							{Name: "discovery.type", Value: "single-node"},
							{Name: "xpack.security.enabled", Value: "false"},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 9200},
							{ContainerPort: 9300},
						},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/usr/share/elasticsearch/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "http", Port: 9200, TargetPort: intstr.FromInt32(9200)},
		{Name: "transport", Port: 9300, TargetPort: intstr.FromInt32(9300)},
	})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

func buildMinio(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "minio",
						Image: "minio/minio:RELEASE.2024-01-16T16-07-38Z",
						Args:  []string{"server", "/data", "--console-address", ":9001"},
						Env: []corev1.EnvVar{
							{Name: "MINIO_ROOT_USER", Value: "admin"},
							{Name: "MINIO_ROOT_PASSWORD", Value: password},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 9000},
							{ContainerPort: 9001},
						},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "api", Port: 9000, TargetPort: intstr.FromInt32(9000)},
		{Name: "console", Port: 9001, TargetPort: intstr.FromInt32(9001)},
	})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}
