# Linux Kernel Networking — A Deep Understanding

**A bottom-up guide for software engineers, systems engineers, and DevOps engineers**  
**Language:** English · **Level:** Fundamentals to advanced · **Platform:** Linux (examples target modern Linux 6.x and Ubuntu/Debian)

> The central idea: networking is a set of cooperating kernel mechanisms. An application requests communication through a socket; the kernel manages protocol state, selects routes, resolves next-hop addresses, processes packets, and delivers them through network devices. A network interface need not be physical, and a Linux machine can act as a host, a switch, and a router at the same time.

This is a standalone Linux networking guide. It intentionally excludes higher-level workload platforms and focuses on the operating system, its networking subsystem, and native Linux tools. All diagrams are Mermaid or text so the document can be published as a web page. Kernel implementation details are presented as conceptual models; exact functions, optimizations, and paths vary by kernel release, driver, protocol, and configuration.

## Table of contents

1. [The Linux kernel and networking](#1-the-linux-kernel-and-networking)
2. [Networking fundamentals and encapsulation](#2-networking-fundamentals-and-encapsulation)
3. [Network interfaces and drivers](#3-network-interfaces-and-drivers)
4. [Ethernet, MAC addresses and switching](#4-ethernet-mac-addresses-and-switching)
5. [IP addressing, subnets and CIDR](#5-ip-addressing-subnets-and-cidr)
6. [ARP, neighbor discovery and the neighbor table](#6-arp-neighbor-discovery-and-the-neighbor-table)
7. [Routing, gateways and policy routing](#7-routing-gateways-and-policy-routing)
8. [Sockets and system calls](#8-sockets-and-system-calls)
9. [TCP, UDP, ICMP and DNS](#9-tcp-udp-icmp-and-dns)
10. [Network namespaces](#10-network-namespaces)
11. [Virtual network devices and veth pairs](#11-virtual-network-devices-and-veth-pairs)
12. [Linux bridge and the host IP interface](#12-linux-bridge-and-the-host-ip-interface)
13. [IP forwarding and Linux as a router](#13-ip-forwarding-and-linux-as-a-router)
14. [Netfilter, nftables and connection tracking](#14-netfilter-nftables-and-connection-tracking)
15. [NAT and port translation](#15-nat-and-port-translation)
16. [The internal packet journey](#16-the-internal-packet-journey)
17. [Queues, CPU processing and offloads](#17-queues-cpu-processing-and-offloads)
18. [MTU, fragmentation and path MTU discovery](#18-mtu-fragmentation-and-path-mtu-discovery)
19. [Advanced virtual networking](#19-advanced-virtual-networking)
20. [Observability, troubleshooting and security](#20-observability-troubleshooting-and-security)
21. [Hands-on laboratory](#21-hands-on-laboratory)
22. [Kernel source code reading map](#22-kernel-source-code-reading-map)
23. [Review questions and answers](#23-review-questions-and-answers)
24. [Glossary and reference commands](#24-glossary-and-reference-commands)
25. [References and further study](#25-references-and-further-study)

---

## 1. The Linux kernel and networking

### 1.1 What is the kernel?

Linux is the kernel: privileged software responsible for managing the CPU, memory, devices, processes, permissions, and communication between programs. A Linux distribution adds user-space programs, libraries, package management, configuration, and services.

A user application cannot normally manipulate network hardware registers directly. It asks the operating system to perform an operation. The CPU enters kernel mode through a controlled system-call mechanism, the kernel validates and executes the operation, and control returns to user space. This mode transition is not necessarily a switch to another process.

```mermaid
flowchart TD
    A[User space: application] --> B[Library API: libc or language runtime]
    B --> C[System call boundary]
    C --> D[Kernel socket and protocol layers]
    D --> E[Routing, filtering and network devices]
    E --> F[Device driver]
    F --> G[Physical NIC]
    G --> H[Network medium]
```

The kernel also handles asynchronous events. A packet may arrive while the application is asleep or while an entirely different process is executing. A network driver and kernel protocol handlers process the packet, queue data, and wake the waiting application when appropriate.

### 1.2 What belongs to which layer?

| Component | Role | Examples |
|---|---|---|
| User application | Implements application protocol and business logic | Nginx, database client, Python HTTP server |
| Library/runtime | Provides convenient interfaces to the OS | libc, Python socket module, PHP streams |
| Kernel networking stack | Implements transport, IP, neighbor and device processing | TCP, UDP, IPv4, IPv6, Netfilter |
| Network driver | Connects the kernel's device abstraction to hardware or software | Ethernet NIC driver, veth driver |
| Hardware | Moves bits and may accelerate packet processing | NIC, DMA engine, PHY |
| Configuration tools | Inspect or change kernel state | `ip`, `ss`, `bridge`, `tc`, `nft`, `ethtool` |

`ip route` does not route packets itself. It sends requests to the kernel (normally using Netlink). The kernel maintains and consults the routing state. Similarly, `ss` queries socket information and `nft` installs packet-processing rules. You can exit all these commands and the configured network continues to operate.

### 1.3 Key kernel objects: a mental model

| Object | Meaning |
|---|---|
| `struct net` | A network namespace and its networking subsystem state |
| `struct net_device` | Kernel representation of a network interface |
| `struct socket` | Socket-layer object connected to the file interface |
| `struct sock` | Internal protocol socket state, specialized for TCP and other protocols |
| `struct sk_buff` | Packet metadata referencing associated data buffers |
| Routing FIB | Forwarding Information Base used in route lookups |
| Neighbor entry | Next-hop link-layer address and reachability state |
| Bridge FDB entry | MAC-to-bridge-port forwarding information |
| Conntrack entry | Tracked flow and related state, including NAT mappings when applicable |

These are different objects, not different names for the same thing. A socket is not a network interface; a route is not a firewall rule; a namespace is not an independent kernel.

### 1.4 Inspect your system

```bash
uname -r
ip -br link
ip -br addr
ip route
ss -tuln
cat /proc/net/dev
```

`/proc` and `/sys` expose views of kernel state. They are not ordinary persistent configuration files. For example, `/sys/class/net` lists network devices visible in the relevant context. Persistent settings usually come from a distribution's network manager or boot configuration, not from the `ip` command itself.

**Checkpoint:** If the `ip` command exits, does an interface stop working? No. The interface remains a kernel object until removed or the relevant state is destroyed.

---

## 2. Networking fundamentals and encapsulation

A network carries information using agreed protocols. Each layer solves a particular problem. The OSI seven-layer model is a useful vocabulary, but Linux does not literally implement seven independent boxes.

| Layer | Responsibility | Example | Unit of data |
|---|---|---|---|
| Application | Meaning and format of the conversation | HTTP, DNS, SSH | Message / bytes |
| Transport (L4) | Communication between endpoints | TCP, UDP | Segment / datagram |
| Network (L3) | Addressing and routing between networks | IPv4, IPv6 | IP packet |
| Data link (L2) | Delivery over a local link | Ethernet, Wi-Fi link layer | Frame |
| Physical (L1) | Physical transmission | Copper, fiber, radio | Bits / signals |

### 2.1 Encapsulation

Suppose an application sends `Hello` over TCP. TCP adds transport information; IP adds source and destination IP addresses; Ethernet adds link-layer addresses for the current hop.

```text
Application data:                    [ Hello ]
TCP segment:              [ TCP hdr | Hello ]
IP packet:      [ IP hdr | TCP hdr | Hello ]
Ethernet frame: [ Eth hdr | IP hdr | TCP hdr | Hello | FCS ]
```

The Ethernet frame check sequence (FCS) is usually generated and validated by hardware; ordinary host packet captures frequently omit it. TCP segmentation and offloads can make the actual sequence of memory objects differ from this simplified model.

```mermaid
flowchart LR
    A[Application bytes] --> B[TCP or UDP]
    B --> C[IPv4 or IPv6]
    C --> D[Ethernet frame]
    D --> E[Local link]
```

### 2.2 Local delivery versus remote delivery

An Ethernet destination identifies the next recipient on the local link. An IP destination identifies the intended IP endpoint. On a routed journey, the link-layer header is normally replaced at each hop. The IP addresses normally remain unchanged unless a mechanism such as NAT or tunneling changes the view of the packet. Routers decrement IPv4 TTL or IPv6 Hop Limit.

Example: laptop `192.168.1.10` sends an IP packet to `203.0.113.20` through a gateway `192.168.1.1`.

| Field on the first Ethernet link | Value |
|---|---|
| Source MAC | Laptop's MAC |
| Destination MAC | Gateway's MAC |
| Source IP | 192.168.1.10 |
| Destination IP | 203.0.113.20 |

The destination IP is **not** replaced by the gateway IP just because a gateway is used. `203.0.113.0/24` is a documentation prefix; this is an illustration, not a live public endpoint.

### 2.3 Bandwidth, latency, throughput and packet rate

- Bandwidth is the theoretical or configured carrying capacity of a link.
- Throughput is the useful rate actually achieved.
- Latency is elapsed time; RTT is the time for a round trip.
- Jitter is variation in timing; packet loss is failure to deliver packets.
- Packets per second (PPS) often matter as much as bandwidth. Many small packets impose more per-packet processing than fewer large ones at the same bit rate.

---

## 3. Network interfaces and drivers

### 3.1 NIC versus interface

A physical NIC is hardware, such as an Ethernet adapter. A network interface is the kernel's software abstraction through which networking happens. A physical NIC usually exposes one or more interfaces, but Linux also supports interfaces with no corresponding physical adapter.

| Interface example | Type | Purpose |
|---|---|---|
| `eth0`, `enp3s0`, `ens33` | Often Ethernet hardware or a virtual device | Link connectivity |
| `wlan0`, `wlp2s0` | Wireless | Wi-Fi connectivity |
| `lo` | Loopback | Local communication |
| `veth0` | Virtual Ethernet | Connect two virtual endpoints |
| `br0` | Bridge | Ethernet switching and optional host L3 attachment |
| `dummy0` | Dummy | Stable local virtual interface |
| `tun0` / `tap0` | Virtual | Exchange packets / frames with a user-space program |

`eth` refers to Ethernet, but a name is not proof of physical hardware. Interface names are unique within a network namespace, not necessarily across all namespaces. An interface also has an index (`ifindex`) that is scoped to its namespace.

```bash
ip -d link show
ip -s link show
ls -l /sys/class/net
ethtool -i enp3s0   # Replace with your actual interface
```

### 3.2 Administrative and operational state

`ip link set dev eth0 up` enables the interface administratively. It does not guarantee a physical link, valid IP address, successful ARP, or working route. `LOWER_UP` indicates lower-layer carrier where supported. The device may be administratively up while operationally down.

IP addresses are configured separately:

```bash
ip addr show dev eth0
```

An interface can carry multiple IPv4 and IPv6 addresses or no IP address at all. A pure L2 bridge port typically does not require an IP address.

### 3.3 Physical receive and transmit

A typical physical NIC has RX and TX queues, descriptor rings, and DMA capabilities. The driver allocates buffers and supplies descriptors; the device transfers data into or out of memory. Interrupts notify the CPU of activity, often with interrupt moderation. NAPI allows efficient polling of completed work.

```mermaid
flowchart LR
    W[Wire] --> N[NIC RX queue]
    N --> M[DMA into RAM]
    M --> D[Driver and NAPI]
    D --> K[Kernel stack]
    K --> S[Socket receive queue]
    S --> A[Application]
```

Virtual devices can implement analogous transmit/receive behavior in software without a wire or physical DMA. The kernel device abstraction allows higher protocol layers to operate without knowing every hardware detail.

---

## 4. Ethernet, MAC addresses and switching

Ethernet commonly uses 48-bit MAC addresses. A unicast MAC identifies a link-layer endpoint; `ff:ff:ff:ff:ff:ff` is the Ethernet broadcast address. A MAC address may be factory assigned, locally assigned, or changed in software; it is not inherently globally trustworthy.

### 4.1 Ethernet frame

A standard Ethernet header contains destination MAC, source MAC and an EtherType/length field. Common EtherTypes include IPv4 (`0x0800`), ARP (`0x0806`) and IPv6 (`0x86dd`). VLAN tags may add information to the header.

### 4.2 How a switch learns

A switch learns from the **source** MAC of arriving frames. It records the ingress port in its Forwarding Database (FDB). It looks up the **destination** MAC to decide which port should receive a unicast frame. Unknown unicast and broadcast frames are flooded to eligible ports (subject to VLAN, spanning tree and other settings). Dynamic entries age out.

```mermaid
flowchart TD
    A[Frame enters port 1] --> B[Learn source MAC on port 1]
    B --> C{Destination MAC known?}
    C -->|Yes| D[Forward to selected eligible port]
    C -->|No| E[Flood eligible ports except ingress]
```

A switch is not required to know the packet's destination IP for ordinary Ethernet forwarding. IP and MAC addressing solve different problems.

### 4.3 Broadcast domains and loops

An Ethernet broadcast domain is the set of links across which a broadcast can propagate. Routers normally separate broadcast domains. A switching loop can duplicate frames and cause broadcast storms; spanning tree protocols block redundant paths to build a loop-free forwarding topology. VLANs can separate logical L2 domains on shared links.

---

## 5. IP addressing, subnets and CIDR

IPv4 addresses are 32 bits, commonly written as four decimal octets. IPv6 addresses are 128 bits. A prefix length tells us how many leading bits identify a network. It is not a property of the IP address alone: `10.0.0.10/24` and `10.0.0.10/16` describe different prefix boundaries.

### 5.1 Example: `192.168.1.10/24`

```text
Address:       192.168.1.10
Prefix length: 24
Subnet mask:   255.255.255.0
Network:       192.168.1.0
Broadcast:     192.168.1.255
Typical host range: 192.168.1.1 through 192.168.1.254
```

A `/24` contains 256 IPv4 addresses. Conventional broadcast subnets reserve the network and broadcast addresses; `/31` point-to-point and `/32` host routes have special semantics.

| Prefix | Mask | Total IPv4 addresses |
|---|---|---:|
| /16 | 255.255.0.0 | 65,536 |
| /24 | 255.255.255.0 | 256 |
| /26 | 255.255.255.192 | 64 |
| /30 | 255.255.255.252 | 4 |
| /32 | 255.255.255.255 | 1 |

### 5.2 Same subnet does not mean connected

Two interfaces configured as `10.0.0.2/24` and `10.0.0.3/24` are expected by their connected routes to be directly reachable. But IP configuration cannot create the underlying link. If the interfaces have no L2 path, ARP fails and communication does not work.

### 5.3 Important address ranges

| Range | Purpose |
|---|---|
| `127.0.0.0/8` | IPv4 loopback; `127.0.0.1` commonly used |
| `10.0.0.0/8` | Private IPv4 |
| `172.16.0.0/12` | Private IPv4 |
| `192.168.0.0/16` | Private IPv4 |
| `169.254.0.0/16` | IPv4 link-local |
| `::1/128` | IPv6 loopback |
| `fe80::/10` | IPv6 link-local |
| `fc00::/7` | IPv6 unique local addresses |
| `0.0.0.0/0`, `::/0` | Default route prefixes |

`0.0.0.0` used as a bind address means all local IPv4 addresses in the applicable socket context; it is not the same thing as a default route. IPv6 link-local destinations may require an interface scope, for example `fe80::1%eth0`.

---

## 6. ARP, neighbor discovery and the neighbor table

Once routing has selected an Ethernet interface and a next-hop IPv4 address, the kernel needs the corresponding MAC address. ARP resolves this mapping. For IPv6, Neighbor Discovery uses ICMPv6, normally with multicast rather than Ethernet broadcast.

### 6.1 ARP example

A (`10.0.0.2`) wants to send to B (`10.0.0.3`) on the same link. A has no neighbor entry yet.

```mermaid
sequenceDiagram
    participant A as Host A
    participant S as Switch
    participant B as Host B
    A->>S: Broadcast ARP request for 10.0.0.3
    S->>B: Flood ARP request
    B->>A: ARP reply with B MAC
    A->>B: IP packet in Ethernet frame to B MAC
```

The switch learns MAC addresses independently of A's neighbor cache. For a remote destination, A resolves the gateway's MAC instead of the remote destination's MAC.

```bash
ip neigh show
ip -6 neigh show
```

Example:

```text
10.0.0.3 dev eth0 lladdr 02:00:00:00:00:03 REACHABLE
```

Common neighbor states: `INCOMPLETE` (resolution pending), `REACHABLE` (recent confirmation), `STALE` (cached but not recently confirmed), `DELAY`/`PROBE` (validation), `FAILED` (resolution unsuccessful), and `PERMANENT` (manually fixed). An entry becoming stale is not itself a fault.

### 6.2 Three distinct tables

| Table | Lookup | Answer | Command |
|---|---|---|---|
| Routing FIB | Destination IP, policy inputs | Egress device and next hop | `ip route`, `ip rule` |
| Neighbor table | Next-hop IP plus interface | Link-layer address and reachability | `ip neigh` |
| Bridge FDB | MAC address and relevant VLAN | Bridge port | `bridge fdb show` |

ARP is not DNS. ARP resolves local IPv4 neighbors; DNS resolves names into resource records, which can include IP addresses.

---

## 7. Routing, gateways and policy routing

### 7.1 What is a gateway?

An IP gateway is a next-hop router used to reach a destination that is not directly connected through the chosen route. It is a role, not a specific type of hardware. A Linux host can perform that role. A default gateway is the next hop used by a default route when no more specific applicable route wins.

```mermaid
flowchart LR
    A[Host A: 192.168.1.10] --- S[LAN switch]
    S --- R[Router: 192.168.1.1]
    R --- N[Other network]
    S --- B[Host B: 192.168.1.20]
```

A sends locally to B without routing through R. To reach another network, A sends the Ethernet frame to R while retaining the intended remote destination IP. R performs its own routing lookup, selects another interface, and forwards the packet.

### 7.2 Reading the routing table

```bash
ip route show
```

Illustrative output:

```text
default via 192.168.1.1 dev eth0 proto dhcp metric 100
10.0.0.0/24 dev eth1 proto kernel scope link src 10.0.0.10
192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.10
```

| Destination | Egress | Next hop |
|---|---|---|
| 10.0.0.50 | eth1 | Destination itself (on-link) |
| 192.168.1.20 | eth0 | Destination itself (on-link) |
| 203.0.113.20 | eth0 | 192.168.1.1 |

`scope link` indicates direct reachability on that link. `src` is the preferred source address for the route. `proto kernel` indicates a route installed by the kernel, often due to an interface address. A metric helps choose between otherwise comparable routes.

### 7.3 Longest prefix match

Given routes for `10.0.0.0/8`, `10.20.0.0/16`, and `10.20.30.0/24`, a destination `10.20.30.40` matches all three. Within the applicable routing table, the most specific `/24` route wins. The default `/0` is the least specific. Policy rules can determine which table is consulted first, so route selection is not simply a global comparison of all prefixes.

```bash
ip route get 10.0.0.50
ip route get 203.0.113.20
ip route show table local
ip route show table all
ip rule show
```

`ip route get` is particularly valuable because it asks the kernel for a route decision. The local table contains routes for local addresses, broadcast addresses and other local delivery entries. `ip route` without a table typically shows the main table.

### 7.4 Policy routing and route types

The Routing Policy Database (RPDB) evaluates rules in priority order. Rules can choose tables based on source address, destination, firewall mark, ingress interface and other selectors. This supports multihomed systems, VPNs and traffic separation. Common route types include `unicast`, `local`, `blackhole`, `unreachable` and `prohibit`.

Multiple equal-cost next hops may be used for ECMP, depending on configuration and kernel behavior. Selection is commonly flow-hashed rather than simple packet-by-packet round robin.

**Checkpoint:** A route tells the kernel where to send; it does not prove the next hop is alive or that the firewall permits traffic.

---

## 8. Sockets and system calls

### 8.1 Why is it called a socket?

A socket is a communication endpoint. Like an electrical outlet, it provides an interface to a larger system without requiring the user to implement the system behind it. The analogy stops there: a network socket is a kernel-managed software object, not a physical connector or a pair of electrical contacts.

A TCP connection normally has a socket at each end. Within one machine, an application's descriptor references its local socket; the kernel handles the protocol machinery behind that endpoint. A socket can send and receive. It is not a port number, nor is it a dedicated physical NIC.

```mermaid
flowchart TD
    A[Application in user space] -->|send or write| B[File descriptor]
    B --> C[Kernel socket and protocol state]
    C --> D[Send queue and TCP/IP stack]
    D --> E[Network device]
    E --> F[Remote network]
    F --> G[Receive processing]
    G --> H[Receive queue of local socket]
    H -->|recv or read| A
```

### 8.2 Socket families and types

| Family | Typical use |
|---|---|
| `AF_INET` | IPv4 |
| `AF_INET6` | IPv6 |
| `AF_UNIX` | Local interprocess communication |
| `AF_PACKET` | Link-layer packet access, often for capture |
| `AF_NETLINK` | Communication with kernel subsystems, including routing configuration |

| Type | Meaning |
|---|---|
| `SOCK_STREAM` | Reliable byte stream for TCP or stream UNIX sockets |
| `SOCK_DGRAM` | Message-oriented datagrams, e.g. UDP |
| `SOCK_RAW` | Lower-level protocol access, subject to privileges |

The family, type and protocol jointly determine behavior. Not all sockets are TCP/IP sockets, and not all have IP addresses or port numbers.

### 8.3 File descriptors

A file descriptor (FD) is a nonnegative integer in a process's descriptor table. It references an open kernel file object, which can represent a socket. Two processes may both have FD 3 and refer to different objects. Conversely, descriptors can refer to the same socket through inheritance, duplication or descriptor passing. Closing one descriptor does not necessarily destroy the socket while other references remain.

### 8.4 TCP server and client lifecycle

```mermaid
sequenceDiagram
    participant S as Server application
    participant K as Server kernel
    participant C as Client
    S->>K: socket()
    S->>K: bind(local address, port)
    S->>K: listen(backlog)
    C->>K: TCP handshake
    S->>K: accept()
    K-->>S: New connected socket descriptor
    C->>K: TCP data
    K-->>S: recv() returns bytes
    S->>K: send() response
    K-->>C: TCP data
```

| Operation | Meaning |
|---|---|
| `socket()` | Create a communication endpoint |
| `bind()` | Select local address and/or port |
| `listen()` | Put a stream socket into passive listening state |
| `connect()` | Establish an association with a peer; TCP performs a handshake |
| `accept()` | Retrieve a queued connection as a new descriptor |
| `send()` / `write()` | Supply outgoing data to the kernel |
| `recv()` / `read()` | Obtain incoming data from the kernel |
| `shutdown()` | Disable one or both directions of a connection |
| `close()` | Release the descriptor |

The listening socket remains available to accept more connections. The established socket stores state for one peer association. The kernel processes handshakes and connection queues independently of when the application calls `accept()`.

### 8.5 How thousands of clients share port 443

A TCP established flow is distinguished within its network context by local and remote IP addresses and ports (the 4-tuple; a 5-tuple also includes protocol). For a server `10.0.0.10:443`:

| Client IP | Client port | Server IP | Server port |
|---|---:|---|---:|
| 10.0.0.21 | 51001 | 10.0.0.10 | 443 |
| 10.0.0.21 | 51002 | 10.0.0.10 | 443 |
| 10.0.0.22 | 51001 | 10.0.0.10 | 443 |

All three can coexist. An incoming packet is demultiplexed to the matching connection. The port is shared; each established connection has its own TCP state. A simplified server with one listener and three accepted connections has four server-side sockets, not counting unrelated sockets.

### 8.6 Buffers, blocking and readiness

`send()` success generally means bytes were accepted into the local networking machinery, not that the peer application read them. TCP acknowledgments confirm receipt at the peer TCP layer, not completion of the remote business operation. A full send buffer may block a blocking socket or yield `EAGAIN` for a nonblocking one. TCP reads can return fewer bytes than requested; message boundaries are not preserved. UDP preserves datagram boundaries, with possible truncation if the receive buffer supplied is too small.

`select`, `poll` and `epoll` provide readiness notification. Event-driven servers can manage many sockets without a thread per connection. Edge-triggered epoll requires careful draining of nonblocking I/O until it would block. `io_uring` provides another asynchronous I/O model, dependent on supported operations and kernel version.

TCP has separate handshake and established-connection queue concepts. `listen(backlog)` controls the completed connection queue subject to system limits; SYN queue handling is influenced by separate parameters and mechanisms such as SYN cookies.

### 8.7 Local sockets and loopback

An IPv4 TCP connection to `127.0.0.1` uses the local IP stack and loopback, not an external wire. A pathname UNIX socket (for example `/run/example.sock`) communicates locally without IP routing. UNIX sockets can also use an abstract address namespace on Linux. A pathname is a filesystem name used to locate an endpoint, not the network data itself.

Inspect sockets:

```bash
ss -ltnp          # Listening TCP sockets and owning processes if permitted
ss -tn state established
ss -tin           # TCP internals where available
ss -s
ss -x             # UNIX sockets
ls -l /proc/$$/fd
```

---

## 9. TCP, UDP, ICMP and DNS

### 9.1 TCP: reliable byte streams

TCP establishes a connection using SYN, SYN-ACK and ACK. Sequence numbers track byte positions; acknowledgments and retransmissions enable reliable delivery while the connection is healthy. TCP presents ordered bytes to applications; it does not preserve application message boundaries.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: SYN seq=x
    S->>C: SYN-ACK seq=y ack=x+1
    C->>S: ACK ack=y+1
    C->>S: Application bytes
    S-->>C: ACK
```

Flow control limits transmission according to the receiver's advertised window. Congestion control adapts to network capacity and signals of congestion. These solve different problems. The amount of data in flight depends on multiple limits including the congestion window and receive window.

TCP states include `LISTEN`, `SYN-SENT`, `SYN-RECV`, `ESTABLISHED`, `FIN-WAIT-1`, `FIN-WAIT-2`, `CLOSE-WAIT`, `LAST-ACK`, `CLOSING`, and `TIME-WAIT`. `TIME-WAIT` is normal protocol behavior; a growing `CLOSE-WAIT` population may indicate an application that fails to close after the peer has closed its sending direction. A reset (RST) terminates a connection abruptly. Keepalive, when enabled, can detect some idle dead peers but is not a substitute for application timeouts.

### 9.2 UDP and other transports

UDP sends datagrams without TCP's handshake, retransmission, ordering or stream semantics. Applications can implement these features themselves. QUIC, for example, implements secure reliable streams and congestion control over UDP in its protocol stack. A UDP socket can use `connect()` to select a peer without establishing a TCP-like handshake.

### 9.3 ICMP

ICMP reports network conditions and supports diagnostic and control functions. `ping` commonly uses ICMP Echo. IPv4 TTL expiration can produce Time Exceeded messages used by traceroute. ICMP errors are also important for path MTU discovery. IPv6 depends on ICMPv6 for key functions including Neighbor Discovery; indiscriminate blocking can break networking.

A successful ping proves that an ICMP exchange worked, not that a TCP service is listening. A failed ping does not by itself prove the host is unavailable.

### 9.4 DNS and name resolution

DNS is normally performed by user-space resolvers and services. Applications often call `getaddrinfo()`; Name Service Switch configuration determines which sources may be consulted, including `/etc/hosts`, DNS and others. The kernel transports DNS traffic but does not generally resolve an application hostname during ordinary IP routing. DNS may use UDP, TCP, or encrypted transports depending on configuration.

```bash
getent ahosts example.com
cat /etc/resolv.conf
resolvectl status     # If systemd-resolved is in use
```

Separate name-resolution problems from IP connectivity: test a known reachable IP and then test the hostname. A network namespace does not automatically create its own filesystem or independent `/etc/resolv.conf`.

---

## 10. Network namespaces

### 10.1 The isolation model

A network namespace is a kernel-maintained networking context. Each context has independent device visibility, routing and neighbor state, port/socket addressing context, firewall rules, and many networking settings. The contexts share the same running kernel and hardware resources. Multiple processes may belong to the same namespace.

```mermaid
flowchart TD
    subgraph K[One Linux kernel]
        subgraph H[Initial network namespace]
            H1[Physical NIC]
            H2[Routes and sockets]
        end
        subgraph R[red namespace]
            R1[Interfaces and routes]
            R2[Socket and firewall state]
        end
        subgraph B[blue namespace]
            B1[Interfaces and routes]
            B2[Socket and firewall state]
        end
    end
```

A freshly created network namespace usually contains only a loopback interface, initially down. It does not automatically inherit the initial namespace's physical NIC, routes, or Internet connectivity. A physical network device can belong to only one network namespace at a time. Moving it changes where the device is visible.

### 10.2 Processes, sockets and namespace lifetime

The kernel associates tasks with namespace references. New network sockets normally use the network namespace of the creating task. Moving a task into another namespace does not automatically migrate sockets already created. An existing socket may still be usable through its descriptor. A namespace remains alive while relevant references exist, including processes and namespace handles. Named namespaces created by `ip netns` are commonly represented by bind-mounted handles under `/run/netns` (often equivalent to `/var/run/netns`).

At the system-call level, `clone()`/`clone3()` and `unshare()` with `CLONE_NEWNET` can create a network namespace, and `setns()` can join an existing one with the necessary permissions. The `ip netns` tool provides a convenient management interface.

```bash
readlink /proc/self/ns/net
lsns -t net
sudo ip netns list
sudo ip netns add red
sudo ip -n red link show
sudo ip netns exec red readlink /proc/self/ns/net
sudo ip netns del red
```

`ip -n red` selects a namespace for an `ip` operation; `ip netns exec red` launches a command in that namespace (with additional setup by iproute2, including optional per-namespace configuration bind mounts). A namespace name is a userspace handle, not the kernel identity itself.

### 10.3 What is and is not isolated

Two separate namespaces can each run a TCP listener on `0.0.0.0:8080` without a normal bind conflict because their IP socket contexts differ. Three applications in the same namespace share the local port space, routes and interfaces. The namespace does not automatically isolate filesystem paths, user IDs, processes, CPU, or RAM; those require other mechanisms. Pathname UNIX socket access is governed by filesystem visibility and permissions, whereas the abstract UNIX socket namespace is network-namespace scoped.

---

## 11. Virtual network devices and veth pairs

Virtual network devices are kernel network interfaces implemented primarily in software. They can transmit packets to another software endpoint, switch them, encapsulate them or expose them to a user-space program.

### 11.1 veth pair

A veth pair is two interconnected Ethernet interfaces. Transmitting through one makes traffic arrive on the other. Think of a virtual Ethernet cable with two endpoints, each of which can belong to a different network namespace. Bringing either side down affects the pair's link state. Deleting one end removes the pair.

```mermaid
flowchart LR
    subgraph R[red namespace]
        A[eth0: 10.0.0.2/24]
    end
    subgraph B[blue namespace]
        C[eth0: 10.0.0.3/24]
    end
    A <-->|veth pair| C
```

Creation and attachment are separate steps:

```bash
sudo ip link add v-red type veth peer name v-blue
sudo ip link set v-red netns red
sudo ip link set v-blue netns blue
```

The two devices now belong to different networking contexts. IP addresses and state must be configured in the appropriate namespaces. See Lab 2 for a complete working example and cleanup.

### 11.2 A virtual device is not automatically a router

A veth pair provides an L2 transport path. It does not select IP routes, perform NAT or grant Internet access by itself. A network may need a bridge for multiple peers, routes to remote prefixes, and a gateway that forwards packets.

---

## 12. Linux bridge and the host IP interface

A Linux bridge is a software Ethernet switch implemented in the kernel. It connects attached network devices, learns source MAC addresses, and forwards frames based on its FDB. It may support VLAN filtering, spanning tree and multicast snooping.

### 12.1 Bridge without an IP address

```mermaid
flowchart TD
    subgraph A[red namespace]
        R[eth0: 10.0.0.2]
    end
    subgraph B[blue namespace]
        U[eth0: 10.0.0.3]
    end
    subgraph H[Host namespace]
        P[veth-red bridge port]
        Q[veth-blue bridge port]
        S[br0: Ethernet switch]
        P --- S
        Q --- S
    end
    R <-->|veth pair| P
    U <-->|veth pair| Q
```

The bridge requires no IPv4 address to forward Ethernet frames. Both end hosts may communicate on the same prefix, provided links and bridge ports are operational and forwarding is permitted. An IPv6 link-local address may be assigned automatically depending on settings; absence of an IPv4 address does not imply absence of all L3 configuration.

### 12.2 Why can a switch have an IP address?

This is the crucial distinction: a Linux bridge combines switching behavior with a network device (`br0`) that the host's own network stack can use as an attachment to that L2 network. Assigning an IP address to `br0` gives the host a Layer 3 presence on the bridged network. It does not turn the forwarding database into an IP routing table.

```bash
sudo ip addr add 10.0.0.1/24 dev br0
```

Now the host can receive IP traffic addressed to `10.0.0.1` and originate IP traffic through `br0`. If a frame is addressed to the host's bridge MAC, the bridge can deliver it locally into the host stack. If a frame is addressed to another endpoint, the bridge normally switches it to the appropriate port.

```mermaid
flowchart TD
    A[Host A: 10.0.0.2] --- P[Bridge port A]
    B[Host B: 10.0.0.3] --- Q[Bridge port B]
    P --- S[Bridge L2 forwarding]
    Q --- S
    S --- L[br0 local host attachment: 10.0.0.1]
    L --- K[Host IP stack: local sockets and routing]
    K --- E[Another host interface]
```

The bridge and the IP interface named `br0` are not two independently created physical devices. The drawing separates two roles of the same bridge device for teaching. IP addresses are normally configured on the bridge master, not on its enslaved ports when those ports are used as pure L2 links.

### 12.3 When does it become a gateway?

The host can become a router for the bridged network when IP forwarding is enabled, routes exist, and policy allows transit. Peers select the host's bridge IP as their next hop. Merely assigning an IP does not enable routing between networks.

| Function | Mechanism |
|---|---|
| Host A to Host B on same bridge | L2 bridge forwarding |
| Host A to host IP `10.0.0.1` | Local delivery through bridge device |
| Host A to another routed network | Host L3 forwarding through kernel routing |
| Private-to-external address translation | Optional NAT via Netfilter |

```bash
ip -d link show type bridge
bridge link show
bridge fdb show br br0
bridge vlan show
```

---

## 13. IP forwarding and Linux as a router

A normal host originates or receives IP packets. A router additionally forwards packets whose destination is not local. Linux can do all these roles simultaneously. IPv4 forwarding is controlled by `net.ipv4.ip_forward`; IPv6 forwarding uses its own settings, including `net.ipv6.conf.all.forwarding`.

```mermaid
flowchart LR
    A[Host A: 10.10.1.2] --> R1[Router iface: 10.10.1.1]
    R1 --> K[Linux forwarding and route lookup]
    K --> R2[Router iface: 10.10.2.1]
    R2 --> B[Host B: 10.10.2.2]
```

A typical routed exchange requires:

1. A route on A toward B via the router.
2. A working link between A and the router.
3. Enabled forwarding, a route toward B, and permissive transit policy on the router.
4. A working link between the router and B.
5. A valid return route from B back to A and permissive policy on the return path.

NAT is not a prerequisite for routing. It is an optional address transformation. Lab 4 creates a router in a dedicated network namespace and demonstrates forwarding without NAT.

```bash
sysctl net.ipv4.ip_forward
```

Do not casually enable or disable forwarding on production systems: it changes security behavior and can affect related IPv4 settings. The labs apply changes only to the dedicated lab router namespace.

Reverse path filtering (`rp_filter`) can reject traffic that fails source-route checks, depending on strict or loose mode. This may matter in asymmetric routing and multihomed systems. Do not disable it globally as a first troubleshooting step; determine why it is triggered.

## 14. Netfilter, nftables and connection tracking

### 14.1 Kernel mechanism versus configuration tool

Netfilter is a framework within the kernel networking stack that allows packet-processing operations at defined points. `nftables` is the modern packet classification framework configured using the `nft` command. `iptables` is an older user-space rule interface; on many distributions it uses an nftables-compatible backend, while legacy installations use the older xtables backend. Do not assume the two command interfaces represent independent firewalls.

Rules can filter packets, mark them for routing or traffic management, log selected events, and perform address translation. A firewall is not the routing table, although packet marks and address changes can influence route decisions.

### 14.2 The major IPv4/IPv6 packet-processing hooks

```mermaid
flowchart TD
    A[Ingress device] --> P[PREROUTING]
    P --> R{Routing decision}
    R -->|Local destination| I[INPUT]
    I --> S[Local protocol and socket delivery]
    R -->|Forwarded destination| F[FORWARD]
    F --> T[POSTROUTING]
    L[Locally generated traffic] --> O[Initial route selection and OUTPUT]
    O --> T
    T --> E[Egress device]
```

This is the usual routed IP model, not a complete kernel call graph. Locally generated packets may undergo a route reevaluation after modifications at OUTPUT. Additional hooks exist, including ingress and bridge-family hooks. A bridge forwarding an Ethernet frame at L2 does not necessarily pass through the normal IP FORWARD hook; bridge filtering and `br_netfilter` can change the observed path.

| Hook | Typical purpose |
|---|---|
| PREROUTING | Inspect or modify incoming IP packets before route selection |
| INPUT | Filter traffic destined for the local machine |
| FORWARD | Filter routed traffic passing through the machine |
| OUTPUT | Filter or modify locally generated traffic |
| POSTROUTING | Inspect or modify outgoing IP packets after routing |

In nftables, a base chain registers at a hook and priority. Names are chosen by the administrator: calling a chain `input` does not register it at INPUT by itself. The hook configuration matters. Several chains can register at one hook; their priorities and verdicts affect processing.

### 14.3 Stateful filtering and conntrack

Connection tracking (conntrack) records flow associations so that packet-processing rules can reason about traffic beyond a single packet. It supports multiple protocols and provides state used by NAT.

| Common nftables state | Meaning |
|---|---|
| `new` | A tracked flow has begun but has not yet met established criteria |
| `established` | A tracked flow has seen traffic consistent with an established association |
| `related` | A new packet or flow is associated with an existing tracked flow, such as certain ICMP errors |
| `invalid` | The packet cannot be classified as valid tracked traffic |
| `untracked` | Tracking was bypassed |

Conntrack state is not exactly the same as the application TCP state machine. For example, UDP can be tracked even though it has no TCP handshake. Conntrack consumes memory and entries expire according to protocol and state timeouts. A full table can cause connectivity failures.

```bash
sudo nft list ruleset
sudo iptables -S             # If iptables is installed
sudo iptables -t nat -S
sudo conntrack -L            # If conntrack-tools is installed
sysctl net.netfilter.nf_conntrack_count
sysctl net.netfilter.nf_conntrack_max
```

Not every kernel has the conntrack module loaded. The last two settings may be absent until the relevant support is available.

### 14.4 Example: a stateful input firewall

The following is a teaching example only. **Do not apply it on a remotely managed host without a management-access plan.** It is not a complete production firewall; in particular, production IPv6 policies must permit essential ICMPv6 traffic. The example accepts loopback, tracked replies, and new TCP traffic to port 8080. Other inbound traffic drops.

```nft
table inet example_filter {
    chain input {
        type filter hook input priority filter; policy drop;
        iifname "lo" accept
        ct state invalid drop
        ct state established,related accept
        ip protocol icmp accept
        meta l4proto ipv6-icmp accept
        tcp dport 8080 accept
    }
}
```

Save rules as a file and validate syntax using `nft -c -f filename.nft` before loading. Lab 5 demonstrates a narrowly scoped firewall inside an isolated network namespace instead of touching the host firewall.

---

## 15. NAT and port translation

Network Address Translation changes address information in packets. It commonly also changes TCP/UDP ports so that multiple flows can share an address. NAT is distinct from routing and filtering: routing selects a path, filtering decides permission, and NAT changes addressing.

### 15.1 Source NAT (SNAT)

Suppose private host A `10.10.1.2:51000` reaches server B `10.10.2.2:8080` through router R. R translates the source to its outgoing address `10.10.2.1`, optionally selecting a different source port.

| Observation point | Source | Destination |
|---|---|---|
| Before NAT | 10.10.1.2:51000 | 10.10.2.2:8080 |
| After NAT | 10.10.2.1:51000 (or translated port) | 10.10.2.2:8080 |
| Reply arrives at router | 10.10.2.2:8080 | 10.10.2.1:51000 (or translated port) |
| Reverse translation | 10.10.2.2:8080 | 10.10.1.2:51000 |

Conntrack records the mapping and supports reverse translation. The application on A does not have to know the translated source address. `masquerade` is a form of SNAT that uses the appropriate outgoing interface address, useful where that address changes dynamically.

### 15.2 Destination NAT (DNAT)

DNAT changes the destination IP and possibly port. For example, a router receiving traffic at `10.10.1.1:9000` may translate its destination to `10.10.2.2:8080`. This is commonly called port forwarding. Route selection and the forwarding firewall must still allow the translated destination, and return traffic must follow a path compatible with the NAT mapping.

```mermaid
flowchart LR
    A[Client] -->|Destination R:9000| R[Router DNAT]
    R -->|Destination B:8080| B[Server]
    B -->|Reply| R
    R -->|Reverse translation| A
```

### 15.3 NAT caveats

- Standard stateful NAT rule lookup determines the mapping for the first packet of a tracked flow; subsequent packets use conntrack state.
- NAT does not replace a firewall. A mapping alone is not a complete security policy.
- Multiple connections can share an external address but must remain distinguishable. Port availability and conntrack capacity can become bottlenecks.
- Hairpin NAT, asymmetric routing and multiple translation layers require careful design.
- IPv6 normally aims for routed end-to-end connectivity, with stateful filtering as appropriate; IPv6 does not inherently require NAT.

---

## 16. The internal packet journey

This chapter connects the user-facing concepts to the kernel implementation. It describes representative Linux paths, not a promise that every packet will execute the same sequence of functions. Local traffic, offloads, XDP, tunneling, protocol options, fast paths, and drivers can alter the path.

### 16.1 The socket buffer (`sk_buff`)

The kernel commonly represents networking data using `struct sk_buff`, often called an skb. The structure contains metadata and references to data storage. It is not simply a byte array holding an entire Ethernet packet.

```text
struct sk_buff (metadata)
  |-- network device reference and protocol information
  |-- packet length and header offsets
  |-- checksum/offload state and other metadata
  |-- references to data buffers
         |
         v
    [ headroom | linear data | tailroom | shared info ]
                      + optional page fragments
```

Headroom allows protocol headers to be prepended where space permits. Tailroom permits data to be appended. Nonlinear buffers can reference additional memory pages. Cloning an skb can share underlying data with another skb, subject to reference counting and copy-on-write requirements. Offloads may cause one skb to represent data that will later be segmented into multiple wire packets.

### 16.2 Transmit path: application to network

```mermaid
flowchart TD
    A[Application send or write] --> B[Socket and transport processing]
    B --> C[Route selection and IP processing]
    C --> D[Netfilter OUTPUT and POSTROUTING as applicable]
    D --> E[Neighbor resolution and link-layer preparation]
    E --> F[Egress traffic control and qdisc]
    F --> G[Network device transmit operation]
    G --> H[Physical driver or virtual peer]
```

For a typical TCP send, the kernel accepts bytes into transport buffers, applies TCP flow and congestion control, generates transmission work, consults route information, prepares IP and link-layer information, and passes eligible traffic toward a device. Packets can wait for neighbor resolution or queue capacity. Routing information may be selected or cached at different stages; the diagram groups operations by responsibility.

For a hardware device, the driver commonly maps data for DMA and places descriptors into a TX ring. The NIC reads the data and transmits frames. Completion processing releases or recycles buffers. For a veth device, the transmit operation delivers traffic to the peer's receive path in software.

### 16.3 Receive path: network to application

```mermaid
flowchart TD
    A[Physical NIC receives frame] --> B[RX descriptor and DMA]
    B --> C[Interrupt notification and NAPI poll]
    C --> X{Native XDP attached?}
    X -->|Pass or no native program| D[skb creation or preparation and GRO]
    X -->|Drop, TX or redirect| E[Alternative action]
    D --> F[Core receive processing]
    F --> G{Bridge, local IP, or other protocol path}
    G -->|Bridged frame| H[Bridge FDB lookup and forwarding]
    G -->|IP packet| I[IP input and Netfilter PREROUTING]
    I --> J{Route decision}
    J -->|Local| K[INPUT and TCP or UDP processing]
    J -->|Transit| L[FORWARD and POSTROUTING toward egress]
    K --> M[Socket lookup and receive queue]
    M --> N[Application reads or is notified]
```

On a typical physical RX path, the driver obtains completed receive data, optionally runs native XDP at an early stage, and hands accepted traffic into the networking stack. Packet classification and route selection determine whether traffic is locally delivered or forwarded. A bridge may intercept and handle the Ethernet frame before ordinary IP input. TCP or UDP processing identifies the appropriate socket; TCP additionally handles sequence and connection state. The application may be woken if it was waiting for data.

XDP can also operate in generic mode (with a later skb-based path) or hardware-offload mode where supported. Virtual devices may have different RX processing than physical NICs.

### 16.4 Local traffic never necessarily reaches hardware

A connection to a local IP often resolves to a route of type `local`. Linux delivers it internally through its local networking path. Two applications using UNIX sockets communicate without IP at all. Two processes on different virtual interfaces can exchange frames entirely in RAM. A physical NIC is necessary only when the selected path actually requires physical transmission.

### 16.5 Packet processing contexts

Networking work can run in application syscall context, interrupt-related contexts, software interrupt processing, kernel worker threads, timers, and driver-specific mechanisms. This explains why high networking load may appear as kernel CPU or softirq time rather than application CPU alone. It also explains why a blocked application does not necessarily block protocol processing.

---

## 17. Queues, CPU processing and offloads

### 17.1 Interrupts and NAPI

At high packet rates, processing an interrupt for every packet would impose substantial overhead. In a typical NAPI design, an event causes the driver to schedule a NAPI poll instance; the poll handler processes completed work using a budget. Interrupt notification can remain suppressed while polling is active. NAPI work commonly executes in softirq context; threaded and busy-poll configurations also exist.

```bash
cat /proc/interrupts
cat /proc/softirqs
cat /proc/net/softnet_stat
```

The raw `softnet_stat` format is kernel-version dependent; use appropriate documentation or tooling before interpreting columns. High NET_RX activity by itself is not necessarily a fault. Look at CPU saturation, drops, latency and workload together.

### 17.2 Scaling across CPUs

| Mechanism | Purpose |
|---|---|
| RSS (Receive Side Scaling) | NIC distributes received flows among hardware queues using a hash |
| RPS (Receive Packet Steering) | Software distributes receive protocol processing across CPUs |
| RFS (Receive Flow Steering) | Attempts to steer receive processing toward the CPU where the consuming application runs |
| XPS (Transmit Packet Steering) | Helps select TX queues according to CPU or RX queue configuration |
| IRQ affinity | Controls CPU placement of interrupt handling where supported |

The aim is to exploit parallelism while preserving flow locality and avoiding unnecessary cache transfers. More queues or more CPUs are not automatically better; measurement and workload characteristics matter.

```bash
ethtool -l eth0       # Supported/current channel configuration
ethtool -S eth0       # Driver-specific statistics
ls /sys/class/net/eth0/queues
```

Replace `eth0` with the actual interface. Some virtual interfaces do not support all ethtool commands.

### 17.3 Queueing disciplines and traffic control

A queueing discipline (qdisc) determines how eligible packets are queued and scheduled for transmission. Some devices use a noqueue path. `tc` also supports classification, ingress policing, shaping, prioritization and actions such as redirecting traffic. Shaping normally delays outgoing traffic to control rate; policing typically drops or marks traffic that exceeds a configured rate.

Common qdiscs include `fq`, `fq_codel`, `htb`, `tbf`, and `netem`. Their applicability depends on device and configuration. Bufferbloat is excessive queueing delay under load, even when throughput appears good.

```bash
tc -s qdisc show
tc filter show dev eth0 ingress
```

### 17.4 Offloads and why packet captures look unusual

| Feature | General role |
|---|---|
| TSO | NIC segments large TCP transmit data into wire-sized segments |
| GSO | Kernel carries larger transmission units and performs or delegates segmentation later |
| GRO | Receive processing combines compatible packets for efficiency |
| LRO | Driver or hardware receive aggregation, with usage constraints |
| Checksum offload | Hardware calculates or validates supported checksums |

A capture taken before transmit segmentation may show a packet larger than the interface MTU. A capture before hardware checksum calculation may appear to have a bad checksum. Neither is automatically evidence of corrupted packets on the wire. Compare captures at different observation points and inspect offload settings.

```bash
ethtool -k eth0
```

Do not disable offloads globally on a production host just to make captures look simpler. Changes can significantly increase CPU use or reduce throughput.

### 17.5 eBPF and XDP

eBPF allows verified programs to run at supported kernel attachment points. Network programs may attach to XDP, traffic control, sockets, cgroups or other supported hooks. XDP is designed for efficient early packet actions such as PASS, DROP, TX and REDIRECT. Native XDP can run before allocation of the usual skb representation; generic XDP is different. The verifier, program type, capabilities, kernel configuration and driver support constrain what a program can do.

An eBPF map stores shared program state or data. It is not automatically a routing table, although programs may use maps to implement forwarding or policy. Tools such as `bpftool`, `bpftrace` and tracing infrastructure can also help observe kernel behavior. Treat program attachment and detachment as privileged production changes.

---

## 18. MTU, fragmentation and path MTU discovery

The Maximum Transmission Unit (MTU) is the largest network-layer packet normally carried over an interface without link-level constraints requiring a smaller unit. An Ethernet interface commonly has an IP MTU of 1500 bytes. Ethernet header, optional VLAN overhead and FCS are additional link-layer overhead, not part of that 1500-byte IP packet.

For IPv4 TCP with no options, a 1500-byte MTU typically yields a 1460-byte TCP maximum segment size (MSS): 1500 minus 20 bytes IPv4 header and 20 bytes TCP header. IPv6 base headers are 40 bytes, giving a typical 1440-byte MSS before options or additional headers. Actual payload size may be smaller because of options, tunnels and path constraints.

### 18.1 Fragmentation and discovery

IPv4 may be fragmented when permitted; if the Don't Fragment flag is set, a router unable to forward the packet can send an ICMP fragmentation-needed error. IPv6 routers do not fragment packets; source nodes handle fragmentation when necessary and use ICMPv6 Packet Too Big feedback. Path MTU Discovery attempts to determine the usable packet size along a path.

A path MTU black hole can cause small packets and TCP handshakes to work while larger transfers stall, especially if required ICMP messages are blocked. Tunneling adds headers and can reduce the effective inner MTU.

```bash
ip link show
tracepath 192.0.2.1           # Replace with a reachable destination
ping -4 -M do -s 1472 HOST    # 1472 data + 8 ICMP + 20 IPv4 = 1500
```

A failed large ping can have multiple causes, including ICMP filtering; it is not definitive proof of MTU trouble. Lab 7 provides an isolated, reproducible MTU experiment.

---

## 19. Advanced virtual networking

Linux offers multiple ways to create or partition network paths. Choose the mechanism based on whether you need L2 switching, L3 forwarding, encapsulation, aggregation or a user-space packet interface.

| Mechanism | Purpose | Layer or behavior |
|---|---|---|
| VLAN (802.1Q) | Separate logical Ethernet domains on shared links | L2 tagging |
| Bonding | Combine interfaces for resilience or load distribution | Link aggregation / failover |
| macvlan | Create virtual interfaces with distinct MAC identities on a parent | L2 |
| ipvlan | Create virtual interfaces that share the parent MAC, with mode-dependent forwarding | L2/L3 |
| VRF | Associate devices with a separate routing table for L3 separation | L3 |
| VXLAN | Carry Ethernet frames over an IP/UDP underlay | L2 overlay |
| GRE / IP-in-IP | Encapsulate network traffic in other network packets | Tunnel |
| TUN | Expose IP packets to user space via a virtual device | L3 |
| TAP | Expose Ethernet frames to user space via a virtual device | L2 |
| WireGuard | Encrypted IP tunneling | L3 VPN |

A VLAN is not a network namespace: VLANs divide L2 forwarding domains, whereas namespaces isolate a much larger set of networking resources. A VRF separates routing domains within a namespace but is not equivalent to full network namespace isolation. VXLAN encapsulates traffic and typically requires a mechanism for learning or distributing remote endpoint reachability.

### 19.1 VLAN example

```text
eth0.10 ---- VLAN 10 --+
                      +--- eth0 --- tagged physical link
eth0.20 ---- VLAN 20 --+
```

The parent link can carry multiple logical VLANs. The remote switch must support and be configured consistently with the tagged traffic. Creating VLAN interfaces locally does not automatically configure a remote switch.

### 19.2 Underlay versus overlay

An underlay is the existing IP network that transports tunnel packets. An overlay is the logical network carried inside them. In VXLAN, an inner Ethernet frame is encapsulated in VXLAN, UDP and outer IP headers. The underlay routes the outer packet; endpoints decapsulate it and process the inner frame. MTU and tunnel endpoint reachability are essential.

---

## 20. Observability, troubleshooting and security

### 20.1 A bottom-up troubleshooting method

Use a precise hypothesis rather than repeatedly restarting services. Determine the namespace, direction, protocol and actual destination. Then work through the relevant layers.

| Question | Tool | Typical evidence |
|---|---|---|
| Am I in the correct network context? | `readlink /proc/self/ns/net`, `ip netns` | Namespace identity |
| Does the device exist and have carrier? | `ip -br link`, `ethtool` | Administrative and link state |
| Is addressing correct? | `ip -br addr` | IP, prefix and interface |
| Which path will the kernel select? | `ip route get DEST`, `ip rule` | Egress, next hop and source |
| Can the next hop be resolved? | `ip neigh` | Neighbor address/state |
| Is L2 forwarding correct? | `bridge link`, `bridge fdb show`, `bridge vlan show` | Ports, MAC learning and VLANs |
| Is routing allowed? | `sysctl`, `nft list ruleset` | Forwarding and firewall |
| Is the service listening? | `ss -ltnp` or `ss -lunp` | Local bind address and port |
| Is there a handshake or reply? | `tcpdump`, `ss -tin` | Actual observed traffic |
| Is name resolution working? | `getent`, `resolvectl` | Name service results |
| Is the system losing packets under load? | `ip -s link`, `ethtool -S`, `nstat`, `tc -s qdisc` | Counters and queue drops |

A TCP refusal commonly means a RST was returned, such as from an unbound port or reject rule. A timeout can mean loss, filtering, an unresponsive peer or return-path trouble. A local `Network is unreachable` error suggests no applicable route. `No route to host` can also arise from neighbor failure or received ICMP errors; do not diagnose solely from the wording.

### 20.2 Capture at multiple points

```bash
sudo tcpdump -ni eth0 'arp or icmp'
sudo tcpdump -ni eth0 'tcp port 8080'
sudo tcpdump -eni eth0 'ip or arp'
sudo tcpdump -ni any 'tcp port 8080'
```

`-n` avoids name lookup, `-e` displays link-layer information where available, and `-i` selects the capture interface. The Linux `any` interface uses a cooked capture format and may show traffic at multiple observation points. It does not replace a specific Ethernet capture when you need original MAC headers. To capture inside another namespace, execute the capture in that namespace.

When investigating routing, capture on both ingress and egress. When investigating NAT, compare address and port fields before and after translation. Use filters and short capture windows; payloads can contain private or confidential information. Never publish unredacted captures without permission.

### 20.3 Performance diagnosis

Useful tools include `ss -s`, `ss -tin`, `nstat`, `sar -n DEV`, `mpstat -P ALL`, `ethtool -S`, `perf` and kernel tracing. Differentiate application wait time, CPU saturation, driver drops, neighbor failures, qdisc queueing, socket receive drops, retransmissions, and conntrack exhaustion. Establish a baseline before adjusting parameters.

### 20.4 Security and privileges

`CAP_NET_ADMIN` authorizes many network configuration operations; `CAP_NET_RAW` authorizes certain raw and packet socket operations. Namespace creation and joining require additional privileges depending on the context. Avoid granting broad networking capabilities to untrusted applications. Bind services to intended local addresses, restrict inbound and forwarding rules, and validate exposure with socket inspection and network tests.

A namespace alone is not a complete security boundary for every operating-system resource. An administrator with sufficient capabilities can configure connections between namespaces. Packet capture can expose other traffic visible at the selected observation point. Filtering should follow the actual forwarding path rather than assumptions about interface names.

---

## 21. Hands-on laboratory

### 21.1 Setup and safety

Use a disposable Linux VM with sudo privileges. A modern Ubuntu 24.04 or later VM is a reasonable starting point. These labs do not need an external Internet connection after packages are installed. They create dedicated namespaces, short interface names and an isolated bridge; they do not alter the host's physical interfaces, default route or firewall.

Install tools on a Debian/Ubuntu-based lab VM:

```bash
sudo apt update
sudo apt install -y iproute2 iputils-ping tcpdump curl python3 nftables conntrack ethtool strace
```

Before starting, verify that the names used below do not already exist:

```bash
sudo ip netns list
ip link show
```

Do not reuse existing names. Each lab has prerequisites and cleanup instructions. Run commands in the stated order. The examples and expected observations were reviewed for consistency but have not been executed on your machine. Kernel permissions, modules and distribution defaults may differ. Use additional terminals for foreground captures and servers; stop them with Ctrl+C before cleanup.

### Lab 1 — Observe namespace isolation

**Goal:** Prove that the same kernel exposes different network contexts to different processes.

```bash
sudo ip netns add ln-red
sudo ip netns add ln-blue
ip -br link
sudo ip -n ln-red -br link
sudo ip -n ln-blue -br link
sudo ip -n ln-red route
sudo ip netns exec ln-red readlink /proc/self/ns/net
sudo ip netns exec ln-blue readlink /proc/self/ns/net
```

Expected: each new namespace has its own `lo`, initially down, and no ordinary connected routes. Namespace identifiers differ. The physical host interfaces remain in the initial namespace.

```bash
sudo ip -n ln-red link set lo up
sudo ip netns exec ln-red ping -c 2 127.0.0.1
sudo ip -n ln-blue -br link show lo
```

Expected: red can use IPv4 loopback; changing red's loopback did not enable blue's loopback. Keep both namespaces for Lab 2.

### Lab 2 — Connect two namespaces directly

**Prerequisite:** Lab 1 namespaces exist. **Goal:** Understand the veth pair and ARP without a router or physical NIC.

```bash
sudo ip link add ln-vr type veth peer name ln-vb
sudo ip link set ln-vr netns ln-red
sudo ip link set ln-vb netns ln-blue
sudo ip -n ln-red link set ln-vr name eth0
sudo ip -n ln-blue link set ln-vb name eth0
sudo ip -n ln-red addr add 10.210.1.2/24 dev eth0
sudo ip -n ln-blue addr add 10.210.1.3/24 dev eth0
sudo ip -n ln-red link set eth0 up
sudo ip -n ln-blue link set eth0 up
sudo ip -n ln-blue link set lo up
sudo ip -n ln-red route
sudo ip netns exec ln-red ping -c 3 10.210.1.3
sudo ip -n ln-red neigh
```

In terminal 2, observe ARP and ICMP:

```bash
sudo ip netns exec ln-blue tcpdump -eni eth0 'arp or icmp'
```

In terminal 1, clear the red neighbor cache entry and ping again:

```bash
sudo ip -n ln-red neigh flush dev eth0
sudo ip netns exec ln-red ping -c 2 10.210.1.3
```

Expected: ARP request, ARP reply, ICMP Echo Request and Echo Reply. Both namespaces can communicate even with no default route. Now bring blue's interface down and observe failure:

```bash
sudo ip -n ln-blue link set eth0 down
sudo ip netns exec ln-red ping -c 1 -W 1 10.210.1.3
sudo ip -n ln-blue link set eth0 up
```

After stopping the capture, clean up:

```bash
sudo ip netns del ln-red
sudo ip netns del ln-blue
```

### Lab 3 — Build a Linux bridge and add host Layer 3 access

**Goal:** Prove that a bridge can switch without an IPv4 address and that adding one attaches the host's IP stack to the network.

```mermaid
flowchart LR
    A[ln-red: 10.210.3.2] --- P[ln-pr]
    B[ln-blue: 10.210.3.3] --- Q[ln-pb]
    P --- S[ln-br0]
    Q --- S
```

```bash
sudo ip netns add ln-red
sudo ip netns add ln-blue
sudo ip link add ln-br0 type bridge
sudo ip link set ln-br0 up
sudo ip link add ln-pr type veth peer name ln-r
sudo ip link add ln-pb type veth peer name ln-b
sudo ip link set ln-r netns ln-red
sudo ip link set ln-b netns ln-blue
sudo ip -n ln-red link set ln-r name eth0
sudo ip -n ln-blue link set ln-b name eth0
sudo ip link set ln-pr master ln-br0
sudo ip link set ln-pb master ln-br0
sudo ip link set ln-pr up
sudo ip link set ln-pb up
sudo ip -n ln-red addr add 10.210.3.2/24 dev eth0
sudo ip -n ln-blue addr add 10.210.3.3/24 dev eth0
sudo ip -n ln-red link set eth0 up
sudo ip -n ln-blue link set eth0 up
sudo ip -n ln-red link set lo up
sudo ip -n ln-blue link set lo up
```

Test before assigning an IPv4 address to the bridge:

```bash
ip -4 addr show dev ln-br0
sudo ip netns exec ln-red ping -c 2 10.210.3.3
bridge link show
bridge fdb show br ln-br0
```

Expected: the bridge has no IPv4 address, but red and blue can communicate. The FDB learns their MAC addresses. Add the host's IPv4 address (verify the lab prefix does not conflict with existing host routes first):

```bash
sudo ip addr add 10.210.3.1/24 dev ln-br0
ip route get 10.210.3.2
sudo ip netns exec ln-red ping -c 2 10.210.3.1
ping -c 2 10.210.3.2
```

Expected: the host now has a connected route via `ln-br0` and can exchange traffic with red, assuming host policy allows it. We have not changed host IP forwarding. The bridge still performs L2 switching regardless of its IPv4 address.

Remove the IPv4 address and retest red-to-blue:

```bash
sudo ip addr del 10.210.3.1/24 dev ln-br0
sudo ip netns exec ln-red ping -c 2 10.210.3.3
sudo ip netns del ln-red
sudo ip netns del ln-blue
sudo ip link del ln-br0
```

### Lab 4 — Build a Linux router without NAT

**Goal:** Connect different subnets, inspect gateways, and prove that routing does not require address translation. The router is in its own namespace, so the initial namespace's forwarding settings are untouched.

```mermaid
flowchart LR
    A[ln-a: 10.210.4.2/24] --- R1[ln-rtr: left 10.210.4.1/24]
    R1 --- R2[ln-rtr: right 10.210.5.1/24]
    R2 --- B[ln-b: 10.210.5.2/24]
```

```bash
sudo ip netns add ln-a
sudo ip netns add ln-b
sudo ip netns add ln-rtr
sudo ip link add ln-va type veth peer name ln-left
sudo ip link add ln-vb type veth peer name ln-right
sudo ip link set ln-va netns ln-a
sudo ip link set ln-vb netns ln-b
sudo ip link set ln-left netns ln-rtr
sudo ip link set ln-right netns ln-rtr
sudo ip -n ln-a addr add 10.210.4.2/24 dev ln-va
sudo ip -n ln-b addr add 10.210.5.2/24 dev ln-vb
sudo ip -n ln-rtr addr add 10.210.4.1/24 dev ln-left
sudo ip -n ln-rtr addr add 10.210.5.1/24 dev ln-right
sudo ip -n ln-a link set ln-va up
sudo ip -n ln-b link set ln-vb up
sudo ip -n ln-rtr link set ln-left up
sudo ip -n ln-rtr link set ln-right up
for ns in ln-a ln-b ln-rtr; do sudo ip -n "$ns" link set lo up; done
sudo ip -n ln-a route add default via 10.210.4.1
sudo ip -n ln-b route add default via 10.210.5.1
```

Disable forwarding in the router namespace and test:

```bash
sudo ip netns exec ln-rtr sysctl -w net.ipv4.ip_forward=0
sudo ip netns exec ln-a ping -c 1 -W 1 10.210.4.1
sudo ip netns exec ln-a ping -c 1 -W 1 10.210.5.2
```

Expected: A can reach the gateway's local IP, but not B through the router. Enable forwarding:

```bash
sudo ip netns exec ln-rtr sysctl -w net.ipv4.ip_forward=1
sudo ip netns exec ln-a ping -c 3 10.210.5.2
sudo ip -n ln-a route get 10.210.5.2
sudo ip -n ln-rtr route get 10.210.5.2
sudo ip -n ln-a neigh
sudo ip -n ln-rtr neigh
```

Expected: A reaches B. A resolves the left-side router MAC, not B's MAC. The router resolves B on its right link. Both hosts have return routes. No NAT rule was installed.

Optional captures (run in two additional terminals):

```bash
sudo ip netns exec ln-rtr tcpdump -eni ln-left icmp
sudo ip netns exec ln-rtr tcpdump -eni ln-right icmp
```

Compare source/destination MAC, unchanged source/destination IP, and decremented TTL. Keep these namespaces for Labs 5–7.

### Lab 5 — Explore listening sockets and a stateful forwarding firewall

**Prerequisite:** Lab 4 is working. Start a temporary HTTP server in B (terminal 2). The directory is intentionally empty so that the server does not expose your working files.

```bash
LAB_HTTP_DIR=$(mktemp -d)
printf 'Hello from namespace B\n' > "$LAB_HTTP_DIR/index.html"
sudo ip netns exec ln-b python3 -m http.server 8080 \
  --bind 10.210.5.2 --directory "$LAB_HTTP_DIR"
```

In terminal 1:

```bash
sudo ip netns exec ln-b ss -ltnp
sudo ip netns exec ln-a curl --connect-timeout 3 http://10.210.5.2:8080/
```

Observe the request with `tcpdump` on the router. To hold an established connection for inspection, run the following in another terminal and leave it open:

```bash
sudo ip netns exec ln-a python3 -c 'import socket,time; s=socket.create_connection(("10.210.5.2",8080)); time.sleep(30)'
```

During the 30-second wait, use `ss -tnp` inside A and B. The server has a listening socket and a separate accepted connection using the same server port. Python's HTTP server is used only as a small lab service.

Install a forwarding firewall **inside the router namespace only**:

```bash
sudo ip netns exec ln-rtr nft -f - <<'NFT'
table inet lab_filter {
    chain forward {
        type filter hook forward priority filter; policy drop;
        ct state invalid drop
        ct state established,related accept
        iifname "ln-left" oifname "ln-right" tcp dport 8080 ct state new accept
    }
}
NFT
```

```bash
sudo ip netns exec ln-rtr nft list ruleset
sudo ip netns exec ln-a curl --connect-timeout 3 http://10.210.5.2:8080/
sudo ip netns exec ln-a ping -c 1 -W 1 10.210.5.2
```

Expected: HTTP works; a new forwarded ICMP echo is dropped. The gateway's local INPUT path is separate from FORWARD. Conntrack allows replies for accepted connections.

```bash
sudo ip netns exec ln-rtr conntrack -L
sudo ip netns exec ln-rtr nft delete table inet lab_filter
```

Keep the HTTP server and router namespaces for Lab 6. If you stop the server, restart it using the same command before testing.

### Lab 6 — Observe SNAT and DNAT

**Prerequisite:** Lab 4 network remains configured, the Lab 5 firewall table is removed, and the HTTP server runs in B.

Add NAT rules in the router namespace only:

```bash
sudo ip netns exec ln-rtr nft -f - <<'NFT'
table ip lab_nat {
    chain prerouting {
        type nat hook prerouting priority dstnat; policy accept;
        iifname "ln-left" ip daddr 10.210.4.1 tcp dport 9000 dnat to 10.210.5.2:8080
    }
    chain postrouting {
        type nat hook postrouting priority srcnat; policy accept;
        oifname "ln-right" ip saddr 10.210.4.0/24 masquerade
    }
}
NFT
```

In two capture terminals:

```bash
sudo ip netns exec ln-rtr tcpdump -ni ln-left 'tcp port 8080 or tcp port 9000'
sudo ip netns exec ln-rtr tcpdump -ni ln-right 'tcp port 8080 or tcp port 9000'
```

In another terminal:

```bash
sudo ip netns exec ln-a curl --connect-timeout 3 http://10.210.5.2:8080/
sudo ip netns exec ln-a curl --connect-timeout 3 http://10.210.4.1:9000/
sudo ip netns exec ln-rtr conntrack -L
```

Expected: both requests reach B. In the direct request, the router translates A's source to `10.210.5.1`. In the port-forwarded request, the left capture shows destination `10.210.4.1:9000`; the right capture shows destination `10.210.5.2:8080` and the translated source. B's HTTP log shows the router as the peer. Reverse translation makes the replies consistent with A's original connections.

```bash
sudo ip netns exec ln-rtr nft delete table ip lab_nat
```

Existing tracked flows can retain prior mappings until expiry. Use fresh connections for comparisons. Do not flush a production conntrack table.

### Lab 7 — MTU and queueing behavior

**Prerequisite:** Lab 4 network is still configured; Lab 5/6 rules have been removed. Observe the initial MTU and qdisc, then lower the router-to-B link MTU on both ends:

```bash
sudo ip -n ln-rtr link show ln-right
sudo ip -n ln-rtr link set ln-right mtu 1200
sudo ip -n ln-b link set ln-vb mtu 1200
sudo ip netns exec ln-a ping -4 -c 2 -M do -s 1000 10.210.5.2
sudo ip netns exec ln-a ping -4 -c 2 -M do -s 1300 10.210.5.2
```

Expected: the smaller packet fits. The larger DF packet exceeds the egress MTU and cannot traverse the path unchanged. The router may report fragmentation-needed, and the sending kernel can cache the smaller path MTU. The exact diagnostic text varies.

Restore MTU:

```bash
sudo ip -n ln-rtr link set ln-right mtu 1500
sudo ip -n ln-b link set ln-vb mtu 1500
```

The example assumes the original veth MTU was 1500; use the original value from your inspection if different. Cached path MTU information may persist for a while. For the next exercise, use small pings.

Add an artificial 50 ms delay to the egress interface toward B:

```bash
sudo ip netns exec ln-rtr tc qdisc replace dev ln-right root netem delay 50ms
sudo ip netns exec ln-a ping -c 4 10.210.5.2
sudo ip netns exec ln-rtr tc -s qdisc show dev ln-right
sudo ip netns exec ln-rtr tc qdisc del dev ln-right root
```

Expected: the ping RTT rises by approximately 50 ms because only one direction is delayed, with normal timing variability. If `netem` is not available, check the relevant kernel module/support.

### Lab 8 — Inspect system calls and local socket operations

This standalone lab needs no namespaces from earlier labs. Use a new namespace to avoid conflicts with existing local services:

```bash
sudo ip netns add ln-sock
sudo ip -n ln-sock link set lo up
```

In terminal 1, start an echo server under `strace`:

```bash
sudo ip netns exec ln-sock strace -f -e trace=network,close python3 -u - <<'PY'
import socket
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(('127.0.0.1', 8080))
    listener.listen(5)
    print('Listening FD:', listener.fileno())
    connection, address = listener.accept()
    with connection:
        print('Connected FD:', connection.fileno(), 'Peer:', address)
        data = connection.recv(4096)
        connection.sendall(data)
PY
```

In terminal 2:

```bash
sudo ip netns exec ln-sock python3 - <<'PY'
import socket
with socket.create_connection(('127.0.0.1', 8080)) as s:
    print('Local endpoint:', s.getsockname())
    print('Remote endpoint:', s.getpeername())
    s.sendall(b'hello kernel')
    print('Received:', s.recv(4096))
PY
```

Expected: the listener and accepted connection have different file descriptors. The client has its own local endpoint with an ephemeral port. `strace` shows the actual system calls selected by the runtime (for example `accept4`, `recvfrom` or `sendto` rather than exactly the Python method names). This simple echo reads once and is not a general-purpose framed TCP protocol.

After both programs exit:

```bash
sudo ip netns del ln-sock
```

### 21.2 Final cleanup for Labs 4–7

Stop all foreground captures and HTTP servers with Ctrl+C. In the terminal where `LAB_HTTP_DIR` was set, remove the temporary `index.html` and its directory:

```bash
if [ -n "${LAB_HTTP_DIR:-}" ]; then
    rm -f -- "$LAB_HTTP_DIR/index.html"
    rmdir -- "$LAB_HTTP_DIR"
fi
```

Confirm there are no remaining lab processes, then remove the dedicated namespaces:

```bash
for ns in ln-a ln-b ln-rtr; do sudo ip netns pids "$ns"; done
sudo ip netns del ln-a
sudo ip netns del ln-b
sudo ip netns del ln-rtr
sudo ip netns list
```

If you stopped midway through a lab, remove only objects you actually created. Removing a namespace name while processes still reference it does not necessarily free the namespace immediately. Never delete unrelated network namespaces or flush the host's network configuration as a cleanup shortcut.

---

## 22. Kernel source code reading map

Start with the conceptual model and working labs before attempting to read the entire networking subsystem. Select the source tag corresponding to the kernel version you want to study. Distribution kernels may carry patches beyond the upstream version.

| Area | Representative upstream source locations |
|---|---|
| Socket system-call layer | `net/socket.c` |
| Common protocol socket implementation | `net/core/sock.c`, `include/net/sock.h` |
| Packet buffers | `net/core/skbuff.c`, `include/linux/skbuff.h` |
| Network device core | `net/core/dev.c`, `include/linux/netdevice.h` |
| Network namespaces | `net/core/net_namespace.c`, `include/net/net_namespace.h` |
| veth driver | `drivers/net/veth.c` |
| Linux bridge | `net/bridge/` |
| IPv4 input, output, forwarding | `net/ipv4/ip_input.c`, `ip_output.c`, `ip_forward.c` |
| IPv4 route and FIB handling | `net/ipv4/route.c`, `fib_trie.c`, `fib_rules.c` |
| Neighbor state and ARP | `net/core/neighbour.c`, `net/ipv4/arp.c` |
| IPv6 | `net/ipv6/` |
| TCP | `net/ipv4/tcp.c`, `tcp_input.c`, `tcp_output.c`, `tcp_ipv4.c` |
| UDP | `net/ipv4/udp.c`, `net/ipv6/udp.c` |
| UNIX sockets | `net/unix/` |
| Netfilter and nftables | `net/netfilter/` |
| Traffic control | `net/sched/` |
| NIC drivers | `drivers/net/ethernet/` |
| BPF core and networking integrations | `kernel/bpf/`, `net/core/` |

### 22.1 How to read the source

1. Choose one observable event: e.g., a TCP connection, an ARP request, or a packet sent over veth.
2. Understand the user-space API and identify the kernel subsystem involved.
3. Read the relevant structures and ownership/lifetime rules.
4. Follow one representative call path. Function names such as `dev_queue_xmit`, `ip_rcv`, and `tcp_v4_rcv` can be useful starting points, not guaranteed universal entry points.
5. Compare the source against a packet capture, socket state and kernel trace from an isolated lab.
6. Identify where route selection, queueing, filtering and device transmission occur. Note branches that differ for local or forwarded traffic.

The upstream source is available at <https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/> and <https://github.com/torvalds/linux>. Use a versioned tag when documenting exact call graphs. Kernel documentation is especially useful for interface contracts and data structures; reading a book from an older kernel version is helpful conceptually but not sufficient for exact implementation claims.

---

## 23. Review questions and answers

Try each question before reading the answer. These are intended to test reasoning, not just memorization.

### 23.1 Fundamentals

**Q1. Does an application send Ethernet frames directly through a physical NIC when it calls a normal TCP `send()`?**

No. It supplies bytes to the socket interface; the kernel manages transport and lower-layer processing.

**Q2. What is the difference between a network interface and a physical network card?**

The interface is a kernel networking abstraction; a physical card is hardware. Virtual interfaces may have no physical card at all.

**Q3. If two devices have IP addresses in the same subnet, must they be able to communicate?**

No. They also need a usable link-layer path and permitted communication. An address and a prefix do not create connectivity.

**Q4. What is the difference between the IP destination and MAC destination of a routed packet?**

The IP destination normally identifies the final IP endpoint. The MAC destination identifies the next recipient on the current Ethernet link.

### 23.2 Routing and switching

**Q5. What does a routing table determine?**

The applicable route, outgoing interface, next hop and related attributes, taking policy routing into account.

**Q6. What does a bridge FDB determine?**

Which bridge port should receive a frame based on its destination MAC and the relevant VLAN context.

**Q7. Why does a host use ARP for the gateway rather than a remote Internet server?**

The gateway is the next hop on its local Ethernet link. The remote server is not directly reachable by local ARP.

**Q8. Can a Linux bridge forward Ethernet frames without an IPv4 address?**

Yes. Ordinary L2 forwarding uses MAC addresses, not the bridge's IPv4 address.

**Q9. Why can the bridge IP be used as a gateway?**

It attaches the Linux host's L3 stack to the bridged network. The host can then route traffic between networks when configured to forward and permitted by policy.

**Q10. Does enabling IP forwarding automatically give every host Internet access?**

No. Correct routes, next-hop reachability, firewall policy, and a return path are also needed; NAT may be needed depending on address design.

### 23.3 Sockets and namespaces

**Q11. Is a port the same as a socket?**

No. A port is a transport-layer number. A socket is a kernel-managed communication endpoint with associated state and operations.

**Q12. How does a TCP server distinguish 10,000 clients on the same local port?**

Established TCP connections are distinguished by their endpoint tuples within the relevant network context.

**Q13. Does `accept()` consume and remove the listening socket?**

No. It returns a descriptor for an accepted connection while the listener can continue accepting other connections.

**Q14. Can three processes share one network namespace?**

Yes. They share networking context but can have their own socket descriptors and connections.

**Q15. Does a new network namespace automatically inherit the physical NIC?**

No. A physical device belongs to one namespace at a time; additional connectivity must be explicitly configured.

**Q16. Is a veth pair a router?**

No. It provides a software Ethernet link. IP routing is a separate operation.

### 23.4 Packet processing and diagnostics

**Q17. Why does a TCP packet capture sometimes show a large packet or a bad checksum on a healthy machine?**

The observation point may precede segmentation or checksum offload. Compare the wire-side view and inspect offload configuration.

**Q18. What happens if a forwarding firewall drops a packet despite a valid route?**

The packet is not forwarded through that path. Correct routing does not override filtering.

**Q19. Is NAT needed to connect every pair of different subnets?**

No. Ordinary routing works with appropriate routes and return paths. NAT changes addresses for a specific design requirement.

**Q20. Why can a successful small ping coexist with a stalled large transfer?**

A path MTU problem, blocked ICMP feedback, or another issue affecting larger packets may exist. A successful small ICMP exchange is limited evidence.

**Q21. Does the kernel wait for an application to call `recv()` before it processes incoming TCP traffic?**

No. It processes protocol events and queues eligible received data independently of when the application reads it, subject to buffer and flow-control limits.

**Q22. Why does a virtual Ethernet connection work even with no physical NIC involved?**

Both endpoints are kernel network devices whose transmit/receive behavior is implemented in software. The data can travel through memory.

---

## 24. Glossary and reference commands

### 24.1 Glossary

| Term | Meaning |
|---|---|
| NIC | Physical or virtual network interface controller; distinguish hardware from kernel interface |
| MAC | Link-layer address used for local frame delivery |
| CIDR | Prefix-length representation of IP network ranges |
| Next hop | The next router or directly reachable endpoint for a packet |
| Gateway | A next-hop router toward another network |
| FIB | Routing forwarding information base |
| RPDB | Routing policy database selecting route lookup behavior |
| ARP / NDP | IPv4 address resolution / IPv6 neighbor discovery |
| FDB | Bridge forwarding database mapping MAC/VLAN to ports |
| Socket | Kernel-managed communication endpoint |
| FD | File descriptor: a process-local integer handle |
| Namespace | Isolated kernel resource context |
| veth | Pair of interconnected virtual Ethernet interfaces |
| Netfilter | Kernel packet-processing hook framework |
| Conntrack | Tracking flow associations and related state |
| SNAT / DNAT | Source / destination address translation |
| skb | Kernel networking packet metadata object |
| NAPI | Kernel networking event and polling mechanism |
| DMA | Direct memory access between device and memory |
| qdisc | Network device queueing discipline |
| MTU / MSS | Maximum transmission unit / TCP maximum segment size |
| RTT | Round-trip time |
| XDP | Programmable early network receive path |
| eBPF | Verified, attachable kernel program infrastructure |

### 24.2 Command reference

```bash
# Interface state and addresses
ip -br link
ip -br addr
ip -d link show
ip -s link show

# Routing and neighbor state
ip route show table all
ip -6 route
ip rule show
ip route get DESTINATION
ip neigh show

# Sockets
ss -ltnp
ss -lunp
ss -tin
ss -x
ss -s

# Network contexts
lsns -t net
ip netns list
ip -n NAME addr
ip netns exec NAME COMMAND

# Switching and forwarding
bridge link
bridge fdb show
bridge vlan show
sysctl net.ipv4.ip_forward

# Filtering and state
sudo nft list ruleset
sudo conntrack -L

# Performance and traffic control
nstat
ethtool -k INTERFACE
ethtool -S INTERFACE
tc -s qdisc show
cat /proc/softirqs

# Capture and system-call observation
sudo tcpdump -eni INTERFACE 'arp or icmp'
strace -f -e trace=network COMMAND
```

Replace uppercase placeholders with real values. Some operations need elevated privileges; some optional tools may not be installed. These inspection commands are generally safer than modifying live network settings, although captures and tracing can expose sensitive data and have performance overhead.

---

## 25. References and further study

### 25.1 Primary documentation

Use these sources to verify kernel behavior and explore the topics further. The guide is an original explanatory synthesis, not a reproduction of any one book or documentation page.

| Topic | Reference |
|---|---|
| Networking documentation index | [Linux kernel networking documentation](https://docs.kernel.org/networking/) |
| Socket APIs | [socket(7)](https://man7.org/linux/man-pages/man7/socket.7.html), [socket(2)](https://man7.org/linux/man-pages/man2/socket.2.html), [accept(2)](https://man7.org/linux/man-pages/man2/accept.2.html) |
| TCP / UDP / IP | [tcp(7)](https://man7.org/linux/man-pages/man7/tcp.7.html), [udp(7)](https://man7.org/linux/man-pages/man7/udp.7.html), [ip(7)](https://man7.org/linux/man-pages/man7/ip.7.html) |
| UNIX sockets | [unix(7)](https://man7.org/linux/man-pages/man7/unix.7.html) |
| Netlink | [netlink(7)](https://man7.org/linux/man-pages/man7/netlink.7.html) |
| Routing | [ip-route(8)](https://man7.org/linux/man-pages/man8/ip-route.8.html), [ip-rule(8)](https://man7.org/linux/man-pages/man8/ip-rule.8.html) |
| Neighbors | [ip-neighbour(8)](https://man7.org/linux/man-pages/man8/ip-neighbour.8.html), [arp(7)](https://man7.org/linux/man-pages/man7/arp.7.html) |
| Namespace isolation | [network_namespaces(7)](https://man7.org/linux/man-pages/man7/network_namespaces.7.html), [ip-netns(8)](https://man7.org/linux/man-pages/man8/ip-netns.8.html), [setns(2)](https://man7.org/linux/man-pages/man2/setns.2.html) |
| Virtual Ethernet | [veth(4)](https://man7.org/linux/man-pages/man4/veth.4.html) |
| Bridge | [Linux Ethernet bridging](https://docs.kernel.org/networking/bridge.html), [bridge(8)](https://man7.org/linux/man-pages/man8/bridge.8.html) |
| Forwarding and IP settings | [Linux IP sysctl documentation](https://docs.kernel.org/networking/ip-sysctl.html) |
| Packet objects | [struct sk_buff](https://docs.kernel.org/networking/skbuff.html), [Networking and network devices APIs](https://www.kernel.org/doc/html/latest/networking/kapi.html) |
| Receive processing | [NAPI](https://docs.kernel.org/networking/napi.html) |
| CPU scaling | [Scaling in the Linux networking stack](https://docs.kernel.org/networking/scaling.html) |
| Offloads | [Segmentation offloads](https://docs.kernel.org/networking/segmentation-offloads.html) |
| Filtering and NAT | [nftables manual](https://netfilter.org/projects/nftables/manpage.html), [Netfilter project](https://netfilter.org/) |
| Traffic control | [tc(8)](https://man7.org/linux/man-pages/man8/tc.8.html), [tc-netem(8)](https://man7.org/linux/man-pages/man8/tc-netem.8.html) |
| BPF | [Linux BPF documentation](https://docs.kernel.org/bpf/) |
| Virtual devices | [ip-link(8)](https://man7.org/linux/man-pages/man8/ip-link.8.html), [TUN/TAP](https://docs.kernel.org/networking/tuntap.html) |
| IPv4/IPv6 and TCP standards | [RFC 791](https://www.rfc-editor.org/rfc/rfc791), [RFC 8200](https://www.rfc-editor.org/rfc/rfc8200), [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293) |
| ARP and IPv6 Neighbor Discovery | [RFC 826](https://www.rfc-editor.org/rfc/rfc826), [RFC 4861](https://www.rfc-editor.org/rfc/rfc4861) |

### 25.2 Books for deeper understanding

| Book | Author | Best use |
|---|---|---|
| [How Linux Works, 3rd Edition](https://nostarch.com/howlinuxworks3) | Brian Ward | Build the operating-system and networking mental model |
| [The Linux Programming Interface](https://man7.org/tlpi/) | Michael Kerrisk | System calls, file descriptors, socket programming and IPC |
| TCP/IP Illustrated, Volume 1, 2nd Edition | Kevin R. Fall and W. Richard Stevens | Protocol behavior and packet-level reasoning |
| [Linux Kernel Networking: Implementation and Theory](https://link.springer.com/book/10.1007/978-1-4302-6197-1) | Rami Rosen | Advanced Linux networking implementation concepts |
| [Understanding Linux Network Internals](https://www.oreilly.com/library/view/understanding-linux-network/0596002556/) | Christian Benvenuti | Detailed historical treatment of Linux networking code |

The last two books are older; verify implementation-specific details against a modern kernel source tree. Read the first book for a broad grounding, use the socket chapters of the second for programming depth, and consult the specialist books after completing the labs.

### 25.3 Suggested learning sequence

| Stage | Chapters | Demonstrate mastery by explaining... |
|---|---|---|
| 1. Fundamentals | 1–7 | How Linux selects an interface, next hop and destination MAC |
| 2. Application boundary | 8–9 | Why many established TCP sockets can share a server port |
| 3. Virtual networking | 10–13 | How independent network contexts can be linked and routed in software |
| 4. Packet policy | 14–15 | The difference between route selection, filtering and translation |
| 5. Internals | 16–19 | How data moves through buffers, devices, CPUs and queues |
| 6. Operational mastery | 20–23 | How to prove a network failure's cause from observations |

---

## Final mental model

```mermaid
flowchart TD
    A[Application] --> B[Socket system calls]
    B --> C[Socket state and protocol stack]
    C --> D[Routing and next-hop resolution]
    D --> E[Packet policy and queueing]
    E --> F[Network device]
    F --> G{Selected path}
    G -->|Local| H[Local delivery]
    G -->|Virtual| I[Virtual device or bridge]
    G -->|Physical| J[NIC and network medium]
    K[Network namespace] -. scopes .-> C
    K -. scopes .-> D
    K -. scopes .-> E
    K -. scopes .-> F
```

This is a responsibility diagram, not an exact sequence of hooks. The key is to separate the mechanisms: sockets connect programs to networking services; network namespaces scope those services; interfaces provide transmission and reception points; bridges switch frames; routing selects IP paths; gateways forward between networks; neighbor discovery identifies link-layer recipients; filtering controls packet policy; and NAT optionally changes addresses. All of these are Linux networking facilities that can be understood, inspected, and combined directly.
