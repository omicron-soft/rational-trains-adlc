import subprocess

from gen import shop_pb2


def run(command):
    print("running", command)
    return subprocess.run(command, check=True)


def order(order_id, total_cents):
    return shop_pb2.Order(id=order_id, total_cents=total_cents)
